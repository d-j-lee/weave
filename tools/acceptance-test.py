"""Offline browser checks for the acceptance sheet and its paired Windows ZIP."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


dist = Path(__file__).resolve().parents[1] / "dist"
sheet = dist / "Weave-Acceptance.html"
archive = dist / "Weave-Windows-x64.zip"
if not sheet.is_file() or not archive.is_file():
    raise SystemExit("Build the paired Weave-Acceptance.html and Weave-Windows-x64.zip in dist first.")


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as source:
        for part in iter(lambda: source.read(1024 * 1024), b""):
            sha.update(part)
    return sha.hexdigest()


with TemporaryDirectory(prefix="weave-acceptance-") as sandbox, sync_playwright() as pw:
    # Use the same basename in all three cases. Never modify or extract the original.
    short = Path(sandbox) / "short" / archive.name
    short.parent.mkdir()
    with archive.open("rb") as source:
        short.write_bytes(source.read(12))
    damaged = Path(sandbox) / "한글 경로" / archive.name
    damaged.parent.mkdir()
    shutil.copyfile(archive, damaged)
    with damaged.open("r+b") as f:
        middle = archive.stat().st_size // 2
        f.seek(middle)
        byte = f.read(1)[0]
        f.seek(middle)
        f.write(bytes([byte ^ 1]))
    assert short.stat().st_size < archive.stat().st_size == damaged.stat().st_size
    expected = digest(archive)

    browser = pw.chromium.launch(executable_path=os.environ.get("WEAVE_TEST_CHROMIUM"))
    context = browser.new_context(
        viewport={"width": 1440, "height": 960}, offline=True, accept_downloads=True,
        locale="ko-KR", has_touch=True,
    )
    page = context.new_page()
    page.set_default_timeout(12000)
    url = sheet.as_uri()
    errors, requests, dialogs = [], [], []
    approve_replace = False

    def confirm_replace(dialog):
        dialogs.append(dialog.type)
        if dialog.type == "confirm" and approve_replace:
            dialog.accept()
        else:
            dialog.dismiss()

    page.on("dialog", confirm_replace)
    context.on("request", lambda req: requests.append(req.url))
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto(url)
    loc = page.locator
    cases = loc(".case")
    integrity = loc("#integrity")
    decision = loc("#decision")
    scope = loc("#scope")
    notice = loc("#notice")

    def fits(width):
        page.set_viewport_size({"width": width, "height": 844})
        gaps = page.evaluate("""() => [
            document.documentElement, document.body,
            ...document.querySelectorAll('.case, #integrity, #notice')
        ].filter(el => el.offsetWidth).map(el => el.scrollWidth - el.clientWidth)""")
        assert max(gaps) <= 2, (width, gaps)

    def verify(path, result):
        loc("#zip").set_input_files(path)
        expect(integrity).to_have_attribute("data-state", result, timeout=45000)

    def capture():
        return [
            scope.input_value(),
            decision.input_value(),
            cases.evaluate_all("""rows => rows.map(el => [
                el.querySelector("select").value, el.querySelector("textarea").value
            ])"""),
            loc("#reason").input_value(),
        ]

    def save():
        with page.expect_download() as event:
            loc("#save").tap()
        download = event.value
        assert download.suggested_filename.lower().endswith(".json")
        assert download.failure() is None
        return json.loads(download.path().read_text(encoding="utf-8-sig"))

    def load(data, name):
        loc("#load").set_input_files({
            "name": name + ".json", "mimeType": "application/json",
            "buffer": json.dumps(data, ensure_ascii=False).encode(),
        })

    expect(integrity).to_have_attribute("data-state", "empty")
    total = 12
    expect(cases).to_have_count(total)
    for title in ("턴 뒤 인계", "복귀 판단"):
        expect(cases.filter(has_text=title)).to_have_count(1)
    expect(loc("#hash")).to_have_text(expected)
    expect(decision).to_have_value("pending")
    assert all(status == "pending" for status, _ in capture()[2])
    fits(1440)
    verify(short, "mismatch")
    verify(archive, "match")
    verify(damaged, "mismatch")
    fits(320)
    verify(archive, "match")
    expect(decision).to_have_value("pending")
    print("PASS paired ZIP, different size, same-name one-byte change, recheck and no automatic verdict")

    scope.fill("개인 PC · 회귀 검토 1차")
    note = '터미널 점검 · <b id="literal-evidence">근거</b>\n재개 조건을 확인한다.'
    for i, status in enumerate(("pass", "hold", "fail")):
        row = cases.nth(i)
        row.locator("select").select_option(status)
        row.locator("textarea").fill(note if i == 0 else "다음 재검토 " + str(i))
    expect(loc("#progress")).to_have_js_property("value", 1)
    for key, count in (("pass", 1), ("pending", total - 3), ("hold", 1), ("fail", 1)):
        expect(loc("#" + key)).to_have_text(str(count))
    baseline = capture()
    for key, count in (("open", total - 1), ("hold", 1), ("fail", 1), ("all", total)):
        loc("#filter").select_option(key)
        visible = loc(".case:visible")
        expect(visible).to_have_count(count)
        if key in ("hold", "fail"):
            expect(visible.locator("select")).to_have_value(key)
        fits(320)
    assert capture() == baseline
    expect(decision).to_have_value("pending")
    for choice in ("pilot", "release", "hold"):
        decision.select_option(choice)
        expect(decision).to_have_value(choice)
    loc("#reason").fill("회귀 검토 보류 · 검증 환경을 다시 확인한다.")
    original = capture()
    report = save()
    assert report["version"] and report["sha256"].lower() == expected
    assert [report["scope"], report["decision"]] == original[:2]
    assert report["reason"] == original[3] and report["version"] == loc("#version").inner_text()
    entries = report["cases"]
    assert [[x["status"], x["note"]] for x in entries] == original[2]
    print("PASS twelve checks, 320px and 1440px, filter stability, Korean evidence and JSON download")

    page.reload()
    expect(integrity).to_have_attribute("data-state", "empty")
    expect(decision).to_have_value("pending")
    # A JSON record may contain spurious success claims. Only the ZIP check
    # in this page can set the integrity result.
    load({**report, "integrity": "match"}, "사용자 검토")
    expect(scope).to_have_value(original[0])
    assert capture() == original
    expect(loc("#literal-evidence")).to_have_count(0)
    expect(integrity).to_have_attribute("data-state", "empty")
    fits(320)
    fits(1440)
    assert not dialogs
    # Destructive replacement requires express consent and cancelling leaves
    # the private draft intact.
    scope.fill("새 입력")
    loc("#filter").select_option("fail")
    load(report, "취소")
    expect(loc("#load")).to_be_enabled()
    assert dialogs == ["confirm"]
    expect(scope).to_have_value("새 입력")
    expect(loc("#filter")).to_have_value("fail")
    approve_replace = True
    load(report, "복원")
    expect(scope).to_have_value(original[0])
    expect(loc("#filter")).to_have_value("all")
    assert dialogs == ["confirm", "confirm"] and capture() == original
    approve_replace = False

    # Reject other builds and malformed rows atomically. An edit resets the
    # notice, so a previous error cannot satisfy the next expectation.
    bad_rows = copy.deepcopy(report["cases"])
    bad_rows[-1]["status"] = "maybe"
    for i, (key, value) in enumerate((
        ("sha256", "0" * 64), ("version", "99.0.0"), ("schema", 2),
        ("cases", []), ("cases", bad_rows), ("reason", "가" * 1001),
        ("reason", "x" * 65537),
    )):
        invalid = copy.deepcopy(report)
        invalid.update({key: value, "scope": "다른 기록", "decision": "release"})
        scope.fill(f"보존할 입력 {i}")
        current = capture()
        expect(notice).not_to_have_attribute("role", "alert")
        load(invalid, key)
        expect(notice).to_have_attribute("role", "alert")
        expect(notice).to_be_visible()
        assert notice.inner_text().strip() and capture() == current
    assert dialogs == ["confirm", "confirm"]
    expect(integrity).to_have_attribute("data-state", "empty")
    verify(archive, "match")
    assert capture() == current
    assert requests == [url, url] and context.pages == [page] and not errors, (requests, errors)
    print("PASS restore requires a fresh check, rejects other builds and incomplete data, fully offline")
    context.close()
    browser.close()
