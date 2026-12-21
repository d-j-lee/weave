# Android에서 위브를 목소리로 부르기

잠금 중에 **“Hey Jarvis” → “브리핑” → “위임 목록” → “첫 번째” → 조건 듣기 → “실행 확정”**으로 이어 간다. PC에서 미리 허용한 일은 이 대화에서 바로 실행한다. 짧은 작업은 결과를 바로 읽고, 긴 작업은 설정한 폰에 한 번 읽어 줄 수 있다. **“확정”만 말하면 실행되지 않는다.** 일반 선택지는 검토 초안용이다. Android 브라우저로 위브를 따로 연결하면 근거와 선택지를 화면으로도 볼 수 있다.

## 처음 연결할 때

1. Windows에서 개인 프로젝트를 열고 **비서**에서 연결을 켠다. PC의 루프백 서버를 본인만 접근할 수 있는 사설 HTTPS 프록시에 연결한다. 예를 들어 Tailscale Serve를 사용한다면 PC, Home Assistant 서버와 폰이 모두 해당 사설망에 연결되고, 서버와 폰에서 PC의 HTTPS 이름을 확인할 수 있어야 한다. 이미 쓰는 서비스 경로를 덮어쓰거나 인터넷에 공개하지 않는다. **주소는 신뢰하는 PC의 루트 주소**만 입력한다. 예시 형식은 `https://weave.example.ts.net`이다.
2. [Home Assistant](https://www.home-assistant.io/installation/windows/)의 설정 디렉터리에서 `configuration.yaml` 옆에 `custom_components/weave_assist/manifest.json`이 놓이도록 이 폴더의 `custom_components/weave_assist` 전체를 복사한다. 기존 통합을 보존한다. Core를 재시작한다. 확인한 환경은 Core 2026.12.3이다.
3. 본인 관리자 계정으로 Android Companion을 등록한다. **설정 → 기기 및 서비스 → 통합 구성요소 추가 → Weave Assist**에서 HTTPS 주소와 PC에서 발급한 10자리 코드(3분 유효)를 입력한다. **위임 실행에 사용할 Android 휴대폰**에 이 폰을 지정한다. 선택을 비워 두면 기존 브리핑과 검토만 쓸 수 있다. 한 번에 개인 프로젝트 한 개를 연결한다. 같은 폰의 브라우저라도 별도 코드가 필요하다.
   - 긴 작업도 손대지 않고 마치려면 **늦게 끝난 작업 결과를 이 폰으로 자동 낭독**을 켠다. 기본값은 꺼짐이다. Android 알림 권한과 한국어 음성 합성, 미디어 음량을 확인한다. HA의 **개발자 도구 → 동작**에 이 폰 전용 `notify.mobile_app_…`가 있어야 한다. 같은 이름의 기기가 있으면 Companion에서 구별되는 이름을 지정한다.
   - 휴대폰 선택 기능이 없는 버전에서 업그레이드하거나 지정한 폰·자동 낭독 설정을 바꿀 때는 PC에서 위임을 철회하고 HA의 **Weave Assist** 통합을 삭제한 뒤 다시 추가한다. 기기를 다시 등록했다면 새 기기를 선택한다.
4. **설정 → 음성 비서**에서 한국어 비서를 만든다. 대화 에이전트를 **Weave Assist**로, 음성 인식과 음성 합성은 각각 **한국어**를 지원하는 엔진으로 지정한다. [Home Assistant Link 음성 처리](https://www.home-assistant.io/voice_control/voice_remote_cloud_assistant/)는 구독과 외부 처리를 수반한다. 이미 설정한 한국어 엔진도 사용할 수 있다. 가능하면 홈 자동화의 로컬 명령 우선 처리를 끄고 위브 전용으로 분리한다.
5. [Android Companion 2026.2.3 이상](https://www.home-assistant.io/voice_control/android/)에서 위 비서를 선택한다. 먼저 앱 안의 Assist로 “브리핑”을 시험한다. 그다음 **Settings → Companion app → Assist for Android → Set as default**에서 기본 디지털 비서를 변경하고 마이크 권한과 **Wake word detection**을 켠다. **Hey Jarvis** 등 제공되는 호출어를 고른다. 잠금 상태에서 호출 후 듣기 신호가 나면 한국어로 말한다. 실험 기능이라 절전 설정과 배터리 영향을 함께 확인한다.
6. 지정한 폰에서 **“기기 번호”**를 말한다. HA 통합 이름 **Weave Assist · XXXXXX**에도 같은 영문·숫자 6자리가 표시된다. PC의 **비서**에서 이 식별표가 일치하는 **Home Assistant** 연결을 고른다. 원하는 작업과 횟수, 기한을 검토한 뒤 사전 위임을 승인한다. 처음에는 **테스트 재실행 1회, 15분**을 권한다. 이때부터 허용 범위 안에서는 PC를 다시 조작할 필요가 없다.

지정한 기기의 등록 계정과 Assist가 전달한 기기 ID가 모두 일치해야 한다. [Companion의 Assist 요청](https://github.com/home-assistant/android/blob/8dda2c56a60a077ce514d9def5ab44f72e4a2020/common/src/main/kotlin/io/homeassistant/companion/android/common/data/websocket/impl/WebSocketRepositoryImpl.kt)은 등록된 기기 ID가 있을 때 이를 보낸다. ID가 빠지면 지정한 폰의 요청도 거절한다. 최신 앱에서 등록 상태를 확인한다. 기기 미지정 시 활성 HA 관리자는 브리핑과 검토를 이용할 수 있다.

**잠금 중 주변 사람도 말로 실행할 수 있다.** 계정과 앱이 전하는 기기 정보로 화자를 식별할 수 없다. 다른 관리자와 공유하지 않는 개인 인스턴스에서 사용한다. 공용 공간으로 이동하기 전에 PC에서 위임을 철회하고 호출어 감지를 끈다. 기본 디지털 비서를 원래 앱으로 변경하면 이 호출 경로를 해제할 수 있다.

## 사전 위임에서 결과 듣기까지

| 말할 때 | 위브가 하는 일 |
| --- | --- |
| “위임 목록”, “실행할 수 있는 일” | 이 연결에 허용된 작업과 남은 횟수를 읽는다. 듣기 신호 후 “첫 번째”, “아니 두 번째”로 조정한다. |
| “테스트 다시 돌려줘” | PC에서 통과·실패까지 확인한 직전 테스트의 같은 대상과 조건으로 재검증할 준비를 한다. |
| “AI 브리핑”, “한 번 시작” | 개인 Claude 환경에서 각각 제한 모드 의견 확인, 승인한 목표의 작업 한 턴을 준비한다. 한 턴은 파일을 바꿀 수 있다. |
| “실행 확정” | 작업명과 조건을 들은 같은 대화에서 90초 이내, 위임이 유효할 때 한 번 접수한다. 접수 시 1회를 쓴다. 다른 사용자·폰·새 대화이거나 상태가 바뀌면 진행하지 않는다. 잘못된 발화나 너무 긴 입력 뒤에는 다시 선택한다. |
| “취소”, “실행 취소” | 아직 접수하지 않은 선택을 비운다. 이미 전달된 작업은 철회 후에도 진행될 수 있다. |
| “결과 알려줘”, “실행 결과” | 해당 연결에 남은 최근 접수의 진행·성공·실패·보류 요약을 다시 읽는다. 응답이 끊기면 재실행 전에 이 말로 먼저 확인한다. 이전 실행 번호가 그대로면 이전 결과라고 구분한다. |

위브는 접수 후 최대 2초 동안 결과를 기다린다. 더 걸리면 먼저 접수 사실을 알린다. 자동 낭독을 켜면 HA가 대기 중인 실행을 약 5초 간격으로 확인하고, 같은 작업의 최종 요약을 **등록된 폰 한 대에 한 번만** [Companion TTS](https://companion.home-assistant.io/docs/notifications/notifications-basic/#text-to-speech-notifications)로 요청한다. 별도 자동화는 필요 없다. 결과를 먼저 물어 최종 답을 들으면 그 알림은 보내지 않는다. 추가 권한이 필요한 작업은 멈춘다. 음성으로 새 권한을 승인할 수 없다.

이 기능은 일반 변화 알림과 별개다. **무음이나 잠금 중에도 주변에 들릴 수 있다.** “조용히”는 변화 알림에만 적용된다. 알림은 푸시 서버를 거칠 수 있으며 전화기 상태나 네트워크에 따라 도착과 재생이 보장되지 않는다. HA 재시작·통합 재인증·위임 철회 등으로 결과 대기가 사라질 수 있다. 이때는 같은 연결에 결과가 남아 있는 동안 직접 “결과 알려줘”로 다시 듣는다.

## 대화와 알림

- **상황 파악** · “짧게”, “브리핑”, “선택지”, “왜”, “내 선택”. 낭독이 끝난 뒤 듣기 신호를 기다린다. 듣기가 끝났으면 다시 호출한다. 긴 대화가 필요할 때는 위브 화면에서 ChatGPT에 보낼 요약을 먼저 검토한다.
- **결정** · “첫 번째”, “아니 두 번째”, “취소”, “확정”. 초안이 바뀌거나 같은 대화가 2분 이상 중단된 경우 최신 상태를 읽고 다시 묻는다. 오래된 발화를 자동 재전송하지 않는다. 새 호출이나 충돌 뒤에 “확정”부터 말하면 먼저 현재 초안을 읽는다. 선택지에 제목이 나오는 것만으로는 충분하지 않다. 같은 대화에서 들은 초안이 그대로일 때 “확정”을 한 번 더 말해야 PC에 검토 요청이 남는다. 연결을 다시 맺으면 이전 대화도 끝내고 새로 시작한다.
- **지켜보기** · “변화 알려줘” 후 PC 상태가 바뀌면 `weave_assist_notice` 이벤트를 발생시킨다. 평소 30초 간격으로 확인하며 통신 중에는 한 번 건너뛸 수 있다. 한 연결 안에서는 같은 알림을 중복 전송하지 않는다. “조용히”와 “알림 끄기”를 지원한다. 변화 알림을 켜고 “30분 뒤에 알려 줘”라고 하면 30분 뒤 한 번 알리고 변화 알림이 다시 켜진다. 기한이 임박한 권한 요청은 PC에서 직접 확인한다.
- **재연결** · 토큰은 최대 8시간 유효하다. PC의 연결을 새로 열었다면 Home Assistant의 재인증 안내에서 새 코드를 입력한다. 재인증하면 식별표가 바뀌므로 PC에서 다시 대조하고 위임한다. 주소가 바뀌면 통합을 삭제하고 다시 등록한다. 삭제 시 해당 토큰의 폐기를 시도한다. PC가 오프라인이거나 분실한 기기가 있으면 PC에서 연결을 끈다.

### 알림에서 화면 열기

원하는 경우에만 아래 설정을 **자동화 만들기 → YAML로 편집**에 넣고 알림 대상과 주소를 바꾼다. 폰에서 해당 알림 채널의 잠금 화면 공개 수준과 소리를 설정한다. 링크는 위브 화면만 연다. 새 브라우저 탭에서 접근하면 다시 연결해야 할 수 있다.

```yaml
alias: 위브 확인할 일
triggers:
  - trigger: event
    event_type: weave_assist_notice
actions:
  - action: notify.mobile_app_my_phone
    data:
      message: "위브에서 확인할 일이 있어요."
      data:
        tag: weave-assist
        visibility: secret
        clickAction: "https://weave.example.ts.net/"
mode: single
```

[TTS 알림](https://companion.home-assistant.io/docs/notifications/notifications-basic/#text-to-speech-notifications)을 선택하면 무음 상태에서도 미디어 소리가 날 수 있다. 본인이 지정한 사적 공간, 벨소리 일반, 통화 중 아님, 방해 금지 꺼짐이 **모두 확인되는 경우에만** 위 자동화의 일반 알림과 별개로 아래 낭독 자동화를 켠다. 기기의 실제 센서 이름을 확인한다. 위치와 상태가 늦게 반영될 수 있어 공동 공간에서는 사용하지 않는다. 낭독 뒤 마이크를 자동으로 열지 않는다.

```yaml
alias: 위브 개인 공간에서만 음성 안내
triggers:
  - trigger: event
    event_type: weave_assist_notice
conditions:
  - condition: state
    entity_id: input_boolean.private_office
    state: "on"
  - condition: state
    entity_id: sensor.my_phone_ringer_mode
    state: normal
  - condition: state
    entity_id: sensor.my_phone_audio_mode
    state: normal
  - condition: state
    entity_id: sensor.my_phone_do_not_disturb_sensor
    state: "off"
actions:
  - action: notify.mobile_app_my_phone
    data:
      message: TTS
      data:
        tts_text: "위브에서 확인할 일이 있어요."
mode: single
```

## 데이터와 확인 범위

Assist가 음성을 인식한 뒤 텍스트와 상태 버전을 위브에 보낸다. 지정한 폰에서는 대화별 임시 난수도 보낸다. HA 사용자와 폰의 등록 ID는 위브로 보내지 않는다. `weave_assist_notice` 이벤트에는 프로젝트 이름, 코드, 토큰, 대화 내용이 없다. HA의 구성 저장소에는 연결 토큰이 남으며 대화 기록·디버그 로그·백업·음성 서비스에는 요청이나 응답이 남을 수 있다. 업무 기밀이나 인증 정보를 말하지 않는다. 위브의 ChatGPT 계정이나 API 키를 여기 입력할 필요가 없다.

소스 저장소에서 Node.js 24 이상과 Python 3.14.2 이상이 설치된 Linux에서 이 디렉터리를 기준으로 재현한다.

```sh
python3.14 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: --no-binary=pyric -r tests/requirements.txt
.venv/bin/python -m unittest discover -s tests -v
```

[Windows verification](../../.github/workflows/windows.yml)의 `assistant` 작업이 같은 명령을 Linux에서 실행하고, **Weave PR quality**가 그 통과를 요구한다. 고정 버전은 [tests/requirements.txt](tests/requirements.txt)에 있다. 순수 Python 의존성 PyRIC만 원본 패키지로 설치한다.

통합 시험 `tests/test_assist.py`은 임시 Core에 통합을 설치하고 실제 Node 서버와 대화 모듈(`tests/host.cjs`), 위임 호스트(`../../tools/assistant-fixture.cjs`)를 호출한다. 프로젝트 사실·작업 실행기·폰 등록·알림 수신처는 모의 환경이며 테스트용 HTTPS 주소는 루프백 HTTP로 연결한다. 기기 호출, 마이크, 한국어 인식·합성, 실제 사설 HTTPS 및 알림 도착은 기기에서 별도로 확인해야 한다.
