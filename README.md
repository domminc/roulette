# 룰렛 (점심 돌림판)

식당을 최대 20곳까지 등록하고 무작위로 한 곳을 뽑는 돌림판입니다.

- 주소: https://룰렛.jejulands.com (`xn--7m2b7o.jejulands.com`)
- 화면: `public/index.html` 한 파일
- 디자인: MAI Design System v1.0 토큰
- 저장: 이 주소에서는 식당 목록이 접속한 브라우저(localStorage)에만 저장됩니다.
- 배포: `main`에 올리면 Cloudflare Workers Builds가 `npx wrangler deploy`를 실행합니다.

로컬 실행: `npm install && npm run dev`
