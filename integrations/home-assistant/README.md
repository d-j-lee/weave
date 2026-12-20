# Android에서 위브를 목소리로 부르기

한국어로 “브리핑”을 요청한 뒤 “근거”, “선택지”, “첫 번째”, “아니 두 번째”, “확정”으로 이어 간다. **확정은 PC에서 검토할 초안을 남긴다.** 이 경로에서는 명령을 실행하거나 권한을 승인하지 않는다. Android 브라우저에서 같은 위브 주소를 열면 근거와 선택지를 보며 이어갈 수 있다.

## 처음 연결할 때

1. Windows에서 개인 프로젝트를 열고 **비서**에서 연결을 켠다. PC의 루프백 서버를 본인만 접근할 수 있는 사설 HTTPS 프록시에 연결한다. 예를 들어 Tailscale Serve를 사용한다면 PC, Home Assistant 서버와 폰이 모두 해당 사설망에 연결되고, 서버와 폰에서 PC의 HTTPS 이름을 확인할 수 있어야 한다. 이미 쓰는 서비스 경로를 덮어쓰거나 인터넷에 공개하지 않는다. **주소는 신뢰하는 PC의 루트 주소**만 입력한다. 예시 형식은 `https://weave.example.ts.net`이다.
2. [Home Assistant](https://www.home-assistant.io/installation/windows/)의 설정 디렉터리에서 `configuration.yaml` 옆에 `custom_components/weave_assist/manifest.json`이 놓이도록 이 폴더의 `custom_components/weave_assist` 전체를 복사한다. 기존 통합을 보존한다. Core를 재시작한다. 확인한 환경은 Core 2026.12.3이다.
3. **설정 → 기기 및 서비스 → 통합 구성요소 추가 → Weave Assist**에서 위 HTTPS 주소와 새 연결 코드를 입력한다. **한 번에 개인 프로젝트 한 개**를 연결한다. 위브에서 3분 안에 쓸 수 있는 10자리 코드를 발급한다. 휴대폰 웹 화면도 쓰려면 첫 연결 완료 후 해당 화면에 쓸 코드를 따로 발급한다.
4. **설정 → 음성 비서**에서 한국어 비서를 만든다. 대화 에이전트를 **Weave Assist**로, 음성 인식과 음성 합성은 각각 **한국어**를 지원하는 엔진으로 지정한다. [Home Assistant Link 음성 처리](https://www.home-assistant.io/voice_control/voice_remote_cloud_assistant/)는 구독과 외부 처리를 수반한다. 이미 설정한 한국어 엔진도 사용할 수 있다. 가능하면 홈 자동화의 로컬 명령 우선 처리를 끄고 위브 전용으로 분리한다.
5. [Android Companion 2026.2.3 이상](https://www.home-assistant.io/voice_control/android/)에서 위 비서를 선택한다. 먼저 앱 안의 Assist로 “브리핑”을 시험한다. 그다음 **Settings → Companion app → Assist for Android → Set as default**에서 기본 디지털 비서를 변경하고 마이크 권한과 **Wake word detection**을 켠다. **Hey Jarvis** 등 제공되는 호출어를 고른다. 잠금 상태에서 호출 후 듣기 신호가 나면 한국어로 말한다. 실험 기능이라 절전 설정과 배터리 영향을 함께 확인한다.

음성 명령은 활성 Home Assistant 관리자 계정으로 연결한 Android 클라이언트에서만 받는다. 다른 관리자와 공유하지 않는 개인 인스턴스를 권장한다. 관리자 권한은 화자 식별 수단이 아니다. 잠금 중 곁에 있는 사람도 요약을 듣거나 초안을 바꿀 수 있다. 공용 공간에서는 호출어 감지를 끈다. 기본 비서를 원래 앱으로 변경하면 이 호출 경로를 해제할 수 있다.

## 대화와 알림

- **상황 파악** · “짧게”, “브리핑”, “선택지”, “왜”, “내 선택”. 낭독이 끝난 뒤 듣기 신호를 기다린다. 듣기가 끝났으면 다시 호출한다. 긴 대화가 필요할 때는 위브 화면에서 ChatGPT에 보낼 요약을 먼저 검토한다.
- **결정** · “첫 번째”, “아니 두 번째”, “취소”, “확정”. 초안이 바뀌거나 같은 대화가 2분 이상 중단된 경우 최신 상태를 읽고 다시 묻는다. 오래된 발화를 자동 재전송하지 않는다. 새 호출이나 충돌 뒤에 “확정”부터 말하면 먼저 현재 초안을 읽는다. 선택지에 제목이 나오는 것만으로는 충분하지 않다. 같은 대화에서 들은 초안이 그대로일 때 “확정”을 한 번 더 말해야 PC에 검토 요청이 남는다. 연결을 다시 맺으면 이전 대화도 끝내고 새로 시작한다.
- **지켜보기** · “변화 알려줘” 후 PC 상태가 바뀌면 `weave_assist_notice` 이벤트를 발생시킨다. 30초 간격으로 확인하며 통신 중에는 한 번 건너뛸 수 있다. 한 연결 안에서는 같은 알림을 중복 전송하지 않는다. “조용히”와 “알림 끄기”를 지원한다. 변화 알림을 켜고 “30분 뒤에 알려 줘”라고 하면 30분 뒤 한 번 알리고 변화 알림이 다시 켜진다. 기한이 임박한 권한 요청은 PC에서 직접 확인한다.
- **재연결** · 토큰은 최대 8시간 유효하다. PC의 연결을 새로 열었다면 Home Assistant의 재인증 안내에서 새 코드를 입력한다. 주소가 바뀌면 통합을 삭제하고 다시 등록한다. 삭제 시 해당 토큰의 폐기를 시도한다. PC가 오프라인이거나 분실한 기기가 있으면 PC에서 연결을 끈다.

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

기존 Assist가 음성을 인식한 뒤 전달한 텍스트와 현재 상태 버전만 위브에 보낸다. 이벤트에는 프로젝트 이름, 코드, 토큰, 대화 내용이 없다. HA의 구성 저장소에는 연결 토큰이 남으며 대화 기록·디버그 로그·백업·음성 서비스에는 요청이나 응답이 남을 수 있다. 업무 기밀이나 인증 정보를 말하지 않는다. 위브의 ChatGPT 계정이나 API 키를 여기 입력할 필요가 없다.

소스 저장소에서 Node.js 24와 Python 3.14.2 이상이 설치된 Linux에서 이 디렉터리를 기준으로 재현한다.

```sh
python3.14 -m venv .venv
.venv/bin/python -m pip install 'homeassistant==2026.12.3' 'gazetteer-matcher==1.1.0' 'hassil==3.13.1' 'home-assistant-intents==2026.12.1'
.venv/bin/python -m unittest discover -s tests -v
```

통합 시험 `tests/test_assist.py`은 임시 Core 인스턴스에 통합을 설치하고 실제 Node 서버와 대화 모듈(`tests/host.cjs`)을 호출한다. 프로젝트 사실만 예시로 제공하고 테스트용 HTTPS 주소는 루프백 HTTP로 연결한다. 기기 호출, 마이크, 한국어 인식·합성, 실제 사설 HTTPS 및 알림 도착은 기기에서 별도로 확인해야 한다.
