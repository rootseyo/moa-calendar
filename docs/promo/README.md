# 모아 캘린더 홍보 영상 (세로 쇼츠)

`moa-promo-shorts.mp4`: 1080×1920, 30fps, 약 30초, H.264 + 무음 AAC 트랙 (YouTube Shorts · Instagram Reels · TikTok용).
배경음악은 들어 있지 않으니 업로드 시 각 플랫폼의 라이선스 음원을 추가하세요.

## 다시 만들기

로컬 서버를 DB 없이 체험 모드로 띄운 뒤 순서대로 실행합니다 (Playwright와 ffmpeg 필요).

```sh
PORT=3917 DATABASE_URL= node server.mjs &
node docs/promo/record.mjs <작업폴더>   # 체험 모드 화면 녹화 → frames/, timeline.json
node docs/promo/cards.mjs <작업폴더>    # 폰 프레임, 자막, 인트로/아웃트로 PNG
python3 docs/promo/compose.py <작업폴더> # 합성 → moa-promo-shorts.mp4
```

`record.mjs`와 `cards.mjs`는 Playwright를 npx 캐시 경로에서 불러오므로, 다른 환경에서는 첫 줄의 import 경로를 바꿔 주세요.
자막 문구는 `cards.mjs`의 `captions`, 장면 순서와 길이는 `record.mjs`의 `mark(...)` 구간에서 바꿉니다.
