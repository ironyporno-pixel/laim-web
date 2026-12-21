# laim-web — 라임(LAIM) 독립 정적 웹 패키지

`laim.co.kr` (Cloudflare Pages 등 정적 호스팅)에 올리기 위한 정적 웹사이트 패키지입니다.
빌드 과정 없이 이 폴더를 그대로 배포하면 됩니다.

## 구조

| 경로 | 내용 | 원본 |
| --- | --- | --- |
| `/` (`index.html`) | 라임 LAIM 플랫폼 (기술자·발주처 GPS 매칭) | `woori-hyunjang/index.html` |
| `/quote/` (`quote/index.html`) | 수공간 인테리어 견적 스튜디오 PRO | `interior-quote-pro/index.html` |
| `fonts/`, `img/` | 라임 페이지 글꼴(WOFF)과 시공 사진 | `woori-hyunjang/fonts/`, `woori-hyunjang/img/` |
| `quote/images/` | 견적 스튜디오 실사 사진·공정 이미지 | `interior-quote-pro/images/` |

모든 참조는 상대 경로(`fonts/...`, `img/...`, `images/...`)라서 폴더째 어느 정적 호스팅에 올려도 동작합니다.

## 로컬 미리보기

```bash
cd projects/laim-web
python3 -m http.server 8000
# http://localhost:8000/        → 라임
# http://localhost:8000/quote/  → 수공간 인테리어 견적 스튜디오 PRO
```

## Cloudflare Pages 설정

- Framework preset: **None**
- Build command: **없음(빈칸)**
- Build output directory: **`/`** (저장소 루트를 출력 디렉터리로 사용)
- Root directory: 저장소 루트(`laim-web` 리포지토리의 최상위)

## 정적 웹 대비 변경점

- 라임 페이지: 변경 없음. 글꼴 3종을 `fonts/`에 번들하고 `@font-face`로 로드하며, 상태 저장은 `localStorage`/`sessionStorage`를 사용합니다(`/api/`·`window.pickle` 호출 없음).
- 견적 스튜디오: Pickle 앱 전용 `prompt:` 링크를 정적 웹에서도 안전하게 동작하도록 보완했습니다.
  - 상담 전화번호가 설정돼 있으면 기존처럼 `tel:` / `sms:` 링크로 동작합니다.
  - 전화번호가 없을 때 CTA 버튼은 `prompt:` 대신 `#` 링크가 되고, 클릭하면 상담 요청 내용을 공유(Web Share API)하거나 클립보드에 복사한 뒤 토스트를 띄웁니다.
  - 그 외 디자인·기능·`localStorage` 키는 기존 미니앱과 동일합니다.
  - 견적 스튜디오는 글꼴 파일을 번들하지 않고 시스템/locally 설치된 Pretendard 폰트 스택을 사용합니다(원본과 동일).
