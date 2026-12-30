# 룰렛 (점심 돌림판)

식당을 최대 20곳까지 등록하고 무작위로 한 곳을 뽑는 돌림판입니다.

- 주소: https://roulette.jejulands.com
- 화면: `public/index.html` 한 파일
- 디자인: MAI Design System v1.0 토큰
- 서버: `worker/index.js`. 목록·결과는 Neon Postgres(Hyperdrive), 실시간 전달은 Durable Object `Room`
- 권한: 보기는 누구나, 추가·삭제·돌리기는 직원 비밀번호를 넣은 사람만
- 추첨: 최근 3번 나온 곳은 빼고 나머지에서 같은 확률로 뽑는다. 남는 곳이 없으면 가장 오래전에 나온 곳부터 다시 넣는다
- 배포: `main`에 올리면 Cloudflare Workers Builds가 `npx wrangler deploy`를 실행합니다.

## 배포 전에 한 번만 할 일

1. Neon `roulette` 프로젝트를 Hyperdrive에 등록하고 ID를 `wrangler.jsonc`에 넣는다(완료). 테이블은 첫 접속 때 자동으로 만들어진다.
2. Cloudflare 대시보드 roulette → 설정 → 변수 및 비밀에 비밀값 `STAFF_PIN`(6자 이상)을 넣는다. 없으면 보기만 된다.
