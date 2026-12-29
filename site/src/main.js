// {{NAME}} landing v4 (design brief-24) — language switch, fixed heading breaks, copy buttons, early-bird link, mobile menu,
// "Works with" popover. No network, no cookies; the language choice is kept in localStorage only.
// cosmos.js (universe) and motion.js (chapters, panels, intro) read copy through window.omaT and follow the 'langchange' event.
'use strict';

// Copy: brief-24 3-6 (chapters, legend, panels, universe tags) + earlier keys (priv.*, plan.*, perk.*, team.*, works.*, wp.*, foot.tm …).
// '|' = line break (headings break exactly there in every language).
const KO = {
  "end.idx": "지금은 무료로",
  "c1.p": "프로젝트마다 하나의 항성계예요. 밝은 곳은 바쁘고, 노랗게 깜빡이는 곳은 나를 기다려요.",
  "c1.t": "팀마다|하나의 은하.",
  "c2.p": "리더 에이전트가 태양이에요. 팀원은 만들기 · 검사 · 리뷰 궤도를 돌고, 바깥에는 merge 승인 단계가 있어요.",
  "c2.t": "프로젝트는|하나의 태양계.",
  "c3.p": "질문과 승인이 맨 위로 올라와요. 그 자리에서 답하면 에이전트 터미널로 바로 들어가요.",
  "c3.t": "나를 기다리면|행성이 멈춰요.",
  "c4.p": "목표를 쓰거나 말해 주세요. 리더가 팀원에게 일을 나누고, 혜성이 궤도 사이로 일을 옮겨요.",
  "c4.t": "한 줄이면|태양이 나눠요.",
  "c5.p": "main · push · 배포는 항상 한 번 더 확인해요. 노트북에서도, 폰에서도.",
  "c5.t": "내 승인 없이는|관문을|넘지 않아요.",
  "c6.p": "같은 와이파이나 Tailscale로 연결해요. 중간에 우리 서버는 없어요.",
  "c6.t": "한 번 찍으면|계속 궤도 위에.",
  "coffee.long": "개발자에게 커피 사 주기",
  "end.coffee": "개발자에게 한 잔",
  "end.n.c": "커피",
  "end.n.p": "개인",
  "end.n.t": "팀",
  "end.personal": "무료 · AGPL-3.0",
  "end.t": "당신의 우주,|여기서 시작해요.",
  "end.team": "개발자 1명당 월 $6",
  "foot.bug": "버그 알리기",
  "foot.connect": "연결",
  "foot.guides": "가이드",
  "foot.harness": "팀 모드",
  "foot.install": "설치",
  "foot.office": "우주 보기",
  "foot.pricing": "가격",
  "foot.privacy": "개인정보",
  "foot.product": "제품",
  "foot.project": "프로젝트",
  "foot.startHarness": "팀 모드 시작하기",
  "foot.tag": "AI 에이전트가 일하는 모습을 작은 우주에서.",
  "foot.tm": "Claude Code는 Anthropic, PBC의, Codex는 OpenAI의, Ollama는 Ollama, Inc.의 상표예요. 그 밖의 이름도 각 소유자의 것이에요. {{NAME}}는 독립 프로젝트이고, 이들과 제휴하거나 보증받지 않았어요.",
  "hero.copy": "복사",
  "hero.github": "GitHub에서 보기",
  "hud.1.risk": "데이터베이스를 바꿔요",
  "hud.1.s": "권한 · 2분 전",
  "hud.1.t": "db-migration이 나를 기다려요",
  "hud.2.r1": "쿠폰 적용",
  "hud.2.r2": "할인 표시",
  "hud.2.r3": "결제 안내",
  "hud.2.split": "lead가 3개로 나눴어요",
  "hud.2.typed": "결제 문서도 업데이트해 줘",
  "hud.3.alt": "또는 노트북에 뜬 4자리 코드를 입력해 주세요",
  "hud.3.face": "Face ID로 승인",
  "hud.3.files": "파일 6개",
  "hud.3.review": "리뷰",
  "hud.3.t": "main에 merge할까요?",
  "hud.3.tests": "테스트 128",
  "hud.4.1": "카메라를 열어요",
  "hud.4.2": "코드를 찍어요",
  "hud.4.3": "노트북에서 허락해요",
  "hud.4.exp": "1:42 뒤에 만료돼요",
  "hud.4.t": "폰 연결하기",
  "hud.4.via": "Tailscale · 암호화 · 지금은 보기만 돼요",
  "hud.allow": "허락",
  "hud.deny": "거절",
  "hud.term": "터미널 ↗",
  "idx.phone": "폰",
  "lg.1": "일하는 중 · 움직여요",
  "lg.2": "나를 기다려요 · 멈춰요",
  "lg.3": "막힘 · 파편이 튀어요",
  "lg.4": "쉬는 중",
  "nav.features": "기능",
  "nav.install": "설치하기",
  "nav.lang": "언어",
  "nav.phone": "폰",
  "nav.pricing": "가격",
  "perk.1.d": "처음 100팀 (또는 v1.0까지), 구독하는 동안",
  "perk.1.t": "평생 가격 고정",
  "perk.2.d": "승인만 하는 팀원은 요금이 들지 않아요",
  "perk.2.t": "비개발자는 무료",
  "perk.3.d": "개발자 3명까지",
  "perk.3.t": "작은 팀은 무료",
  "plan.p.1": "Claude Code·Codex·Gemini CLI·Ollama·API 키·웹훅 자동 연결",
  "plan.p.2": "우주 보기 · 대시보드 · 기록",
  "plan.p.3": "팀 모드로 일 나눠 맡기기 (herdr)",
  "plan.p.cta": "GitHub에서 보기",
  "plan.p.desc": "지금 바로, 내 컴퓨터에서.",
  "plan.p.guide": "설치 방법 보기 →",
  "plan.p.name": "개인",
  "plan.p.note": "1분이면 설치 · 계정이 필요 없어요",
  "plan.p.price": "무료",
  "plan.p.sub": "오픈 소스 · 계정이 필요 없어요",
  "plan.t.1": "함께 보는 우주",
  "plan.t.2": "팀 비용과 예산",
  "plan.t.3": "개발자가 아닌 팀원의 승인",
  "plan.t.4": "도구끼리 겹치는 곳 찾기",
  "plan.t.desc": "얼리버드 · 결제는 나중에",
  "plan.t.name": "팀",
  "pricing.title": "지금은 무료로",
  "priv.1": "이미 있는 에이전트 로그(Claude Code, Codex)는 <b>읽기만</b> 해요.",
  "priv.2": "<b>API 키는 로컬에만</b>, 나만 읽을 수 있는 설정 파일에 저장해요.",
  "priv.3": "기본적으로 <b>통계를 보내지 않아요</b>. 이 웹사이트에도 추적기나 쿠키가 없어요.",
  "priv.4": "AGPL-3.0 <b>오픈소스</b> — 무엇을 하는지 직접 확인할 수 있어요.",
  "priv.sub": "{{NAME}}는 로컬 웹앱이에요. 코드, 프롬프트, 대화 기록은 내 컴퓨터에 머물러요.",
  "priv.title": "아무것도 내 컴퓨터|밖으로 나가지 않아요.",
  "skip": "본문으로 건너뛰기",
  "team.3": "모든 팀 30일 무료 체험",
  "team.badge": "곧 출시",
  "team.coffee": "또는 개발자에게 커피 사 주기",
  "team.cta": "얼리버드 가격 예약하기",
  "team.per": " / 개발자 1명 · 한 달",
  "team.soon": "얼리버드 가격 예약 — 곧 열려요",
  "team.year": "또는 연 $60",
  "u.g.acme": "기다림 2 · 에이전트 6명",
  "u.g.docs": "일하는 중 · 에이전트 1명",
  "u.g.pw": "일하는 중 · 에이전트 2명",
  "u.gate": "merge 승인",
  "u.gate.s": "승인 1 · feat/coupons",
  "u.lead": "lead · 6개 중 1개 끝",
  "u.lead.s": "결제 화면에 쿠폰 적용",
  "u.o1": "만들기",
  "u.o2": "검사",
  "u.o3": "리뷰",
  "u.s.api": "쿠폰 적용 · 62%",
  "u.s.cart": "할인 표시 · 40%",
  "u.s.db": "답을 기다려요 · 2분",
  "u.s.rev": "차례를 기다려요",
  "u.s.test": "128개 중 3개 실패",
  "works.label": "함께 쓰는 도구",
  "works.more": "+{n}개 더",
  "wp.cli": "CLI 에이전트",
  "wp.cloud": "클라우드 API",
  "wp.hook": "그 밖에",
  "wp.ide": "IDE 에이전트",
  "wp.local": "로컬 모델",
  "wp.mux": "터미널 관리",
  "wp.req": "연결 요청하기 ↗",
  "wtag.observe": "보기만 돼요",
  "wtag.soon": "곧 지원해요",
};
const ZH = {
  "end.idx": "现在免费",
  "c1.p": "每个办公室都是一个恒星系。明亮的在忙，闪着琥珀色的在等你。",
  "c1.t": "每个团队|都是一个星系。",
  "c2.p": "主智能体是太阳。团队成员沿着构建、测试、审查的轨道运行，merge 关口在最外圈。",
  "c2.t": "每个办公室|都是一个太阳系。",
  "c3.p": "提问和审批会浮到最上面。当场回复，答案直接进入智能体的终端。",
  "c3.t": "需要你时，|行星会停下。",
  "c4.p": "输入或说出目标。主智能体把工作分给成员，彗星在轨道之间传递。",
  "c4.t": "一句话，|太阳来拆分。",
  "c5.p": "main、push 和部署都会再确认一次——在电脑或手机上。",
  "c5.t": "没有你的批准，|什么都|过不了关。",
  "c6.p": "同一 Wi-Fi 或 Tailscale。中间没有我们的服务器。",
  "c6.t": "扫一次，|一直在轨道上。",
  "coffee.long": "请开发者喝杯咖啡",
  "end.coffee": "请开发者喝一杯",
  "end.n.c": "咖啡",
  "end.n.p": "个人",
  "end.n.t": "团队",
  "end.personal": "免费 · AGPL-3.0",
  "end.t": "你的宇宙|从这里开始。",
  "end.team": "每位开发者每月 $6",
  "foot.bug": "报告问题",
  "foot.connect": "连接",
  "foot.guides": "指南",
  "foot.harness": "Harness",
  "foot.install": "安装",
  "foot.office": "办公室",
  "foot.pricing": "价格",
  "foot.privacy": "隐私",
  "foot.product": "产品",
  "foot.project": "项目",
  "foot.startHarness": "开始使用 harness",
  "foot.tag": "在像素太空站里看 AI 智能体工作。",
  "foot.tm": "Claude Code 是 Anthropic, PBC 的商标，Codex 是 OpenAI 的商标，Ollama 是 Ollama, Inc. 的商标。其他名称均归各自所有者所有。{{NAME}} 是独立项目，与上述公司无关联，也未获其认可。",
  "hero.copy": "复制",
  "hero.github": "在 GitHub 查看",
  "hud.1.risk": "会修改数据库",
  "hud.1.s": "权限 · 2 分钟前",
  "hud.1.t": "db-migration 在等你",
  "hud.2.r1": "优惠券",
  "hud.2.r2": "折扣标签",
  "hud.2.r3": "结账指南",
  "hud.2.split": "lead 拆成了 3 个任务",
  "hud.2.typed": "把结账文档也更新一下",
  "hud.3.alt": "或输入电脑上显示的 4 位代码",
  "hud.3.face": "用 Face ID 批准",
  "hud.3.files": "6 个文件",
  "hud.3.review": "审查",
  "hud.3.t": "merge 到 main？",
  "hud.3.tests": "测试 128",
  "hud.4.1": "打开相机",
  "hud.4.2": "扫描二维码",
  "hud.4.3": "在电脑上允许",
  "hud.4.exp": "1:42 后过期",
  "hud.4.t": "连接手机",
  "hud.4.via": "Tailscale · 加密 · 目前仅查看",
  "hud.allow": "允许",
  "hud.deny": "拒绝",
  "hud.term": "终端 ↗",
  "idx.phone": "手机",
  "lg.1": "工作中 · 运行",
  "lg.2": "等你 · 停下",
  "lg.3": "卡住 · 碎片",
  "lg.4": "休息",
  "nav.features": "功能",
  "nav.install": "安装",
  "nav.lang": "语言",
  "nav.phone": "手机",
  "nav.pricing": "价格",
  "perk.1.d": "前 100 个团队（或至 v1.0），订阅期间有效",
  "perk.1.t": "终身锁定价格",
  "perk.2.d": "只负责审批的成员不收费",
  "perk.2.t": "非开发者免费",
  "perk.3.d": "开发者不超过 3 人的团队",
  "perk.3.t": "小团队免费",
  "plan.p.1": "自动连接 Claude Code、Codex、Gemini CLI、Ollama、API 密钥、Webhook",
  "plan.p.2": "办公室 · 区块视图 · 仪表盘",
  "plan.p.3": "用 harness 分派任务（herdr）",
  "plan.p.cta": "在 GitHub 查看",
  "plan.p.desc": "现在就能用，在你的电脑上。",
  "plan.p.guide": "安装方法 →",
  "plan.p.name": "个人",
  "plan.p.note": "一分钟安装 · 无需账号",
  "plan.p.price": "免费",
  "plan.p.sub": "开源 · 无需账号",
  "plan.t.1": "共享办公室",
  "plan.t.2": "团队费用与预算",
  "plan.t.3": "非开发者同事审批",
  "plan.t.4": "冲突诊断",
  "plan.t.desc": "早鸟价 · 现在无需付款",
  "plan.t.name": "团队",
  "pricing.title": "现在免费",
  "priv.1": "对你已有的智能体日志（Claude Code、Codex）<b>只读</b>访问。",
  "priv.2": "<b>API 密钥只存本地</b>，保存在只有你能读取的配置文件中。",
  "priv.3": "默认<b>不收集任何统计</b>。本网站也没有追踪器或 Cookie。",
  "priv.4": "基于 AGPL-3.0 <b>开源</b>——它做了什么，你都能看到。",
  "priv.sub": "{{NAME}} 是本地 Web 应用。你的代码、提示词和对话记录都留在你的电脑上。",
  "priv.title": "任何数据都不会|离开你的电脑。",
  "skip": "跳到正文",
  "team.3": "所有团队 30 天免费试用",
  "team.badge": "即将推出",
  "team.coffee": "或者请开发者喝杯咖啡",
  "team.cta": "预约抢先体验价",
  "team.per": " / 开发者 / 月",
  "team.soon": "预约抢先体验价——即将开放",
  "team.year": "或 $60 / 年",
  "u.g.acme": "2 个等待 · 6 位",
  "u.g.docs": "工作中 · 1 位",
  "u.g.pw": "工作中 · 2 位",
  "u.gate": "merge 关口",
  "u.gate.s": "1 个审批 · feat/coupons",
  "u.lead": "lead · 目标 1/6",
  "u.lead.s": "结账页加优惠券",
  "u.o1": "构建",
  "u.o2": "测试",
  "u.o3": "审查",
  "u.s.api": "优惠券 · 62%",
  "u.s.cart": "折扣标签 · 40%",
  "u.s.db": "等你回复 · 2 分钟",
  "u.s.rev": "空闲",
  "u.s.test": "3/128 失败",
  "works.label": "支持",
  "works.more": "另外 {n} 个",
  "wp.cli": "CLI 代理",
  "wp.cloud": "云 API",
  "wp.hook": "其他",
  "wp.ide": "IDE 代理",
  "wp.local": "本地模型",
  "wp.mux": "终端复用器",
  "wp.req": "申请新的连接器 ↗",
  "wtag.observe": "仅查看",
  "wtag.soon": "即将支持",
};
const JA = {
  "end.idx": "いまは無料",
  "c1.p": "オフィスはそれぞれ恒星系。明るいところは作業中、琥珀色に点滅しているところはあなたを待っています。",
  "c1.t": "チームはそれぞれ|ひとつの銀河。",
  "c2.p": "リーダーが太陽。メンバーはビルド・テスト・レビューの軌道を回り、いちばん外に merge のゲートがあります。",
  "c2.t": "オフィスは|ひとつの太陽系。",
  "c3.p": "質問と承認がいちばん上に。その場で答えると、エージェントのターミナルにそのまま届きます。",
  "c3.t": "あなたが必要なとき、|惑星は止まる。",
  "c4.p": "目標を書くか、話すだけ。リーダーが仕事を配り、彗星が軌道のあいだを運びます。",
  "c4.t": "一行で、|太陽が振り分ける。",
  "c5.p": "main・push・デプロイは必ずもう一度確認。ノートPCでもスマホでも。",
  "c5.t": "あなたの承認なしに|ゲートは|越えられない。",
  "c6.p": "同じ Wi-Fi か Tailscale で。間に私たちのサーバーはありません。",
  "c6.t": "一度スキャンすれば、|ずっと軌道の上。",
  "coffee.long": "開発者にコーヒーをおごる",
  "end.coffee": "開発者に一杯",
  "end.n.c": "コーヒー",
  "end.n.p": "個人",
  "end.n.t": "チーム",
  "end.personal": "無料 · AGPL-3.0",
  "end.t": "あなたの宇宙は|ここから。",
  "end.team": "開発者1人あたり月 $6",
  "foot.bug": "不具合を報告",
  "foot.connect": "連携",
  "foot.guides": "ガイド",
  "foot.harness": "ハーネス",
  "foot.install": "インストール",
  "foot.office": "オフィス",
  "foot.pricing": "料金",
  "foot.privacy": "プライバシー",
  "foot.product": "製品",
  "foot.project": "プロジェクト",
  "foot.startHarness": "ハーネスを始める",
  "foot.tag": "AI エージェントの働きをピクセルの宇宙ステーションで。",
  "foot.tm": "Claude Code は Anthropic, PBC の、Codex は OpenAI の、Ollama は Ollama, Inc. の商標です。その他の名称もそれぞれの所有者に帰属します。{{NAME}} は独立したプロジェクトであり、これらの企業と提携しておらず、承認も受けていません。",
  "hero.copy": "コピー",
  "hero.github": "GitHub で見る",
  "hud.1.risk": "データベースを変更します",
  "hud.1.s": "権限 · 2分前",
  "hud.1.t": "db-migration があなたを待っています",
  "hud.2.r1": "クーポン",
  "hud.2.r2": "割引バッジ",
  "hud.2.r3": "決済ガイド",
  "hud.2.split": "lead が 3 つに分けました",
  "hud.2.typed": "決済ドキュメントも更新して",
  "hud.3.alt": "またはノートPCに表示された4桁のコードを入力",
  "hud.3.face": "Face ID で承認",
  "hud.3.files": "6 ファイル",
  "hud.3.review": "レビュー",
  "hud.3.t": "main に merge しますか？",
  "hud.3.tests": "テスト 128",
  "hud.4.1": "カメラを開く",
  "hud.4.2": "コードを読み取る",
  "hud.4.3": "ノートPCで許可",
  "hud.4.exp": "1:42 後に期限切れ",
  "hud.4.t": "スマホを接続",
  "hud.4.via": "Tailscale · 暗号化 · 今は閲覧のみ",
  "hud.allow": "許可",
  "hud.deny": "拒否",
  "hud.term": "ターミナル ↗",
  "idx.phone": "スマホ",
  "lg.1": "作業中・移動",
  "lg.2": "あなた待ち・停止",
  "lg.3": "停滞・破片",
  "lg.4": "休憩",
  "nav.features": "機能",
  "nav.install": "インストール",
  "nav.lang": "言語",
  "nav.phone": "スマホ",
  "nav.pricing": "料金",
  "perk.1.d": "先着100チーム（またはv1.0まで）、購読中",
  "perk.1.t": "価格をずっと固定",
  "perk.2.d": "承認だけするメンバーには料金がかかりません",
  "perk.2.t": "非開発者は無料",
  "perk.3.d": "開発者3人以下のチーム",
  "perk.3.t": "小さなチームは無料",
  "plan.p.1": "Claude Code・Codex・Gemini CLI・Ollama・APIキー・Webhookを自動接続",
  "plan.p.2": "オフィス · ブロック表示 · ダッシュボード",
  "plan.p.3": "ハーネスで仕事を任せる（herdr）",
  "plan.p.cta": "GitHubで見る",
  "plan.p.desc": "今すぐ、あなたのPCで。",
  "plan.p.guide": "インストール方法 →",
  "plan.p.name": "個人",
  "plan.p.note": "1分でインストール · アカウント不要",
  "plan.p.price": "無料",
  "plan.p.sub": "オープンソース · アカウント不要",
  "plan.t.1": "共有オフィス",
  "plan.t.2": "チームのコストと予算",
  "plan.t.3": "開発者でないメンバーの承認",
  "plan.t.4": "競合の診断",
  "plan.t.desc": "早期割引 · 今は支払い不要",
  "plan.t.name": "チーム",
  "pricing.title": "いまは無料",
  "priv.1": "既存のエージェントログ（Claude Code、Codex）は<b>読み取りのみ</b>。",
  "priv.2": "<b>API キーはローカルのみ</b>、あなただけが読める設定ファイルに保存。",
  "priv.3": "デフォルトで<b>テレメトリなし</b>。このサイトにもトラッカーや Cookie はありません。",
  "priv.4": "AGPL-3.0 の<b>オープンソース</b> — 何をしているか確かめられます。",
  "priv.sub": "{{NAME}} はローカルの Web アプリです。コード、プロンプト、会話履歴はあなたのコンピューターに残ります。",
  "priv.title": "何もあなたのマシンの|外に出ません。",
  "skip": "本文へスキップ",
  "team.3": "すべてのチームに 30 日間の無料トライアル",
  "team.badge": "近日公開",
  "team.coffee": "または開発者にコーヒーをおごる",
  "team.cta": "早期割引価格を予約",
  "team.per": " / 開発者 / 月",
  "team.soon": "早期割引価格を予約 — 近日受付開始",
  "team.year": "または年 $60",
  "u.g.acme": "2 件待ち · 6人",
  "u.g.docs": "作業中 · 1人",
  "u.g.pw": "作業中 · 2人",
  "u.gate": "merge ゲート",
  "u.gate.s": "承認 1 · feat/coupons",
  "u.lead": "lead · 目標 1/6",
  "u.lead.s": "決済画面にクーポン",
  "u.o1": "ビルド",
  "u.o2": "テスト",
  "u.o3": "レビュー",
  "u.s.api": "クーポン · 62%",
  "u.s.cart": "割引バッジ · 40%",
  "u.s.db": "あなた待ち · 2分",
  "u.s.rev": "待機",
  "u.s.test": "3/128 失敗",
  "works.label": "対応ツール",
  "works.more": "ほか {n} 件",
  "wp.cli": "CLI エージェント",
  "wp.cloud": "クラウド API",
  "wp.hook": "その他",
  "wp.ide": "IDE エージェント",
  "wp.local": "ローカルモデル",
  "wp.mux": "ターミナルマルチプレクサ",
  "wp.req": "コネクタをリクエスト ↗",
  "wtag.observe": "閲覧のみ",
  "wtag.soon": "近日対応",
};
// EN is the HTML itself; keys that only appear after a state change (or only in the renderer) are added here.
const EN = {
  "team.cta": "Reserve early-bird pricing",
  "team.soon": "Reserve early-bird pricing — coming soon",
  "works.more": "+{n} more",
  "hud.2.typed": "Also update the checkout docs",
  "u.g.acme": "2 waiting · 6 agents",
  "u.g.docs": "working · 1 agent",
  "u.g.pw": "working · 2 agents",
  "u.gate": "merge gate",
  "u.gate.s": "1 approval · feat/coupons",
  "u.lead": "lead · goal 1/6",
  "u.lead.s": "coupons at checkout",
  "u.o1": "build",
  "u.o2": "test",
  "u.o3": "review",
  "u.s.api": "coupons · 62%",
  "u.s.cart": "discount badge · 40%",
  "u.s.db": "waiting on you · 2 min",
  "u.s.rev": "resting",
  "u.s.test": "3/128 failed",
};
const DICT = { en: EN, ko: KO, zh: ZH, ja: JA };
const HTML_LANG = { en: 'en', ko: 'ko', zh: 'zh-Hans', ja: 'ja' };
// <title> per language (qa-17 C4); en = the one in index.html
const TITLE = { en: document.title, ko: '{{NAME}} — AI 팀이 일하는 모습을 한눈에', zh: '{{NAME}} — 一眼看清你的 AI 团队如何工作', ja: '{{NAME}} — AI チームの働きを、ひと目で' };
const COPIED = { en: 'copied', ko: '복사했어요', zh: '已复制', ja: 'コピーしました' };

const root = document.documentElement;
const reserve = document.getElementById('reserve');
let lang = 'en';

document.querySelectorAll('[data-i18n]').forEach((el) => { if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.innerHTML; });
// '|' marks a line break: each part becomes <span class="br"> (a block line in chapter headings; see styles.css)
const JOIN = { en: ' ', ko: ' ', zh: '', ja: '' };
// "+N more" on the Works with row: N = working connectors in the popover that aren't in the row (marked data-x in index.html)
const MORE_N = String(document.querySelectorAll('#works-pop [data-x]').length);
const t = (key) => { let v = DICT[lang][key] ?? EN[key]; if (typeof v === 'string') v = v.replace('{n}', MORE_N); return typeof v === 'string' && v.includes('|') ? v.split('|').map((p) => `<span class="br">${p}</span>`).join(JOIN[lang]) : v; };
// plain text for the renderer / panels (no markup)
window.omaT = (key) => String(DICT[lang][key] ?? EN[key] ?? key).replaceAll('|', ' ');

// early-bird form: the URL lives only in the button's data-form-url; empty → non-clickable "coming soon"
const formUrl = (reserve.dataset.formUrl || '').trim();
if (/^https:\/\/\S+$/.test(formUrl)) {
  reserve.href = formUrl;
  reserve.target = '_blank';
  reserve.rel = 'noopener noreferrer';
  reserve.removeAttribute('aria-disabled');
  reserve.dataset.i18n = 'team.cta';
}

function setLang(l, save = true) {
  lang = Object.hasOwn(DICT, l) ? l : 'en'; // own keys only (sec-12 S12-1: no inherited 'constructor' from storage)
  root.lang = HTML_LANG[lang];
  document.title = TITLE[lang] ?? TITLE.en;
  syncSwitcher();
  document.querySelectorAll('[data-i18n]').forEach((el) => { const v = t(el.dataset.i18n); if (el.innerHTML !== v) el.innerHTML = v; });
  document.dispatchEvent(new CustomEvent('langchange', { detail: { lang } }));
  if (save) try { localStorage.setItem('lang', lang); } catch { /* storage blocked: choice lasts this visit only */ }
}

// language switcher (brief-24 addendum): a button that opens a listbox (↑↓ move, Enter / Space pick, Esc / outside click close),
// plus a four-button row inside the phone menu sheet. Picking re-renders the copy in place — no reload, scroll and camera stay.
const CODE = { en: 'EN', ko: 'KO', zh: 'ZH', ja: 'JA' };
const NATIVE = { en: 'English', ko: '한국어', zh: '中文', ja: '日本語' };
const lsw = document.getElementById('lsw'), lswBtn = document.getElementById('lsw-btn'), lswList = document.getElementById('lsw-list');
const opts = lswList ? [...lswList.querySelectorAll('[role="option"]')] : [];
let active = 0;
function syncSwitcher() {
  if (lswBtn) { document.getElementById('lsw-code').textContent = CODE[lang]; lswBtn.setAttribute('aria-label', `${t('nav.lang')}: ${NATIVE[lang]}`); }
  opts.forEach((o) => o.setAttribute('aria-selected', String(o.dataset.lang === lang)));
  document.querySelectorAll('.lrow [data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
}
function setActive(i) {
  active = (i + opts.length) % opts.length;
  opts.forEach((o, k) => o.classList.toggle('act', k === active));
  lswList.setAttribute('aria-activedescendant', opts[active].id);
}
function openList() {
  if (!lswList.hidden) return;
  lswList.hidden = false; lswBtn.setAttribute('aria-expanded', 'true');
  setActive(Math.max(0, opts.findIndex((o) => o.dataset.lang === lang)));
  lswList.focus();
}
function closeList(refocus) {
  if (lswList.hidden) return;
  lswList.hidden = true; lswBtn.setAttribute('aria-expanded', 'false');
  if (refocus) lswBtn.focus();
}
if (lsw) {
  lswBtn.addEventListener('click', () => (lswList.hidden ? openList() : closeList(true)));
  lswBtn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openList(); } });
  opts.forEach((o, k) => {
    o.addEventListener('click', () => { setLang(o.dataset.lang); closeList(true); });
    o.addEventListener('pointermove', () => { if (active !== k) setActive(k); });
  });
  lswList.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(opts.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLang(opts[active].dataset.lang); closeList(true); }
    else if (e.key === 'Escape') { e.preventDefault(); closeList(true); }
    else if (e.key === 'Tab') closeList(false);
  });
  lswList.addEventListener('focusout', (e) => { if (!lsw.contains(e.relatedTarget)) closeList(false); });
  document.addEventListener('click', (e) => { if (!lsw.contains(e.target)) closeList(false); });
}
document.querySelectorAll('.lrow [data-lang]').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
window.omaLang = () => lang;

// copy: Clipboard API when allowed; otherwise select the text (and try the legacy copy command) — never throws.
// Success: the label says "copied" for 1.6 s.
function wireCopy(btn, code) {
  if (!btn || !code) return;
  const label = btn.querySelector('[data-i18n="hero.copy"]');
  let timer = 0;
  btn.addEventListener('click', async () => {
    let ok = false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(code.textContent); ok = true; } } catch { ok = false; }
    if (!ok) {
      const range = document.createRange(); range.selectNodeContents(code);
      const s = window.getSelection(); if (s) { s.removeAllRanges(); s.addRange(range); }
      try { ok = document.execCommand('copy'); } catch { ok = false; }
    }
    if (!ok) return; // text stays selected for a manual copy
    label.textContent = COPIED[lang];
    btn.classList.add('done');
    clearTimeout(timer); timer = setTimeout(() => { label.innerHTML = t('hero.copy'); btn.classList.remove('done'); }, 1600);
  });
}
wireCopy(document.getElementById('copy'), document.getElementById('cmd'));
wireCopy(document.getElementById('copy2'), document.getElementById('cmd2'));
// mobile menu (<details>, opens without JS): closes after picking a link, on Esc (focus back to the button),
// on a click outside, and when the screen gets wide enough for the inline links; Tab stays inside while open
const menu = document.querySelector('.menu');
if (menu) {
  const summary = menu.querySelector('summary');
  const close = (refocus) => { if (!menu.open) return; menu.open = false; if (refocus) summary.focus(); };
  menu.querySelectorAll('.menu-panel a').forEach((a) => a.addEventListener('click', () => close(false)));
  menu.addEventListener('keydown', (e) => {
    if (!menu.open) return;
    if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
    if (e.key !== 'Tab') return;
    const items = [summary, ...menu.querySelectorAll('.menu-panel a')];
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) close(false); });
  window.matchMedia('(min-width: 761px)').addEventListener('change', (e) => { if (e.matches) close(false); });
}

// "Works with" popover (brief-15 3-6): click / tap / Enter / Space toggles and pins it; a mouse hover opens it until the pointer leaves.
// Closes on Esc (focus back to the pill), a click outside, or keyboard focus leaving the pill + popover.
const more = document.getElementById('works-more');
const pop = document.getElementById('works-pop');
if (more && pop) {
  let pinned = false;
  let timer = 0;
  const inside = (n) => !!n && (more.contains(n) || pop.contains(n));
  const open = (pin) => { clearTimeout(timer); if (pin) pinned = true; if (!pop.hidden) return; pop.hidden = false; more.setAttribute('aria-expanded', 'true'); };
  const close = (refocus) => { clearTimeout(timer); pinned = false; if (pop.hidden) return; pop.hidden = true; more.setAttribute('aria-expanded', 'false'); if (refocus) more.focus(); };
  more.addEventListener('click', () => { if (pop.hidden || !pinned) open(true); else close(false); });
  [more, pop].forEach((el) => {
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { if (pop.hidden) open(false); else clearTimeout(timer); } });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pinned) { clearTimeout(timer); timer = setTimeout(() => close(false), 220); } });
    el.addEventListener('focusout', (e) => { if (e.relatedTarget && !inside(e.relatedTarget)) close(false); }); // null = a click on blank space (handled below)
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { e.preventDefault(); close(inside(document.activeElement)); } });
  document.addEventListener('click', (e) => { if (!inside(e.target)) close(false); });
}

// nav: transparent over the universe, a solid plate once the opaque sections after the chapters slide under it
const nav = document.querySelector('nav.top'), after = document.querySelector('main .after');
if (nav && after) {
  let queued = false;
  const check = () => { queued = false; nav.classList.toggle('solid', after.getBoundingClientRect().top < nav.offsetHeight); };
  window.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(check); } }, { passive: true });
  window.addEventListener('resize', check);
  check();
}

// English on a first visit (user decision: the browser language isn't followed); only a saved pick overrides it
let saved = null;
try { saved = localStorage.getItem('lang'); } catch { /* ignore */ }
setLang(saved || 'en', false); // setLang keeps own keys only; nothing is stored until the visitor picks
