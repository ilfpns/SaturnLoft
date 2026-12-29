// {{NAME}} landing v3 (design brief-16) — language switch, phrase breaks, copy buttons, early-bird link, mobile menu, "Works with" popover,
// typing widths per language, Block view board scaling, pausing loops off screen. No network, no cookies; the language choice is kept in localStorage only.
'use strict';

// Copy: .herdr/design/landing2/copy-16.json (brief-16) + earlier keys (priv.*, plan.*, perk.*, team.*, works.*, wp.*, foot.tm …). '|' = phrase break.
const KO = {
  "ask.title": "에이전트가 물으면|바로 알아요",
  "blk.e.api": "쿠폰 적용",
  "blk.e.db": "마이그레이션",
  "blk.lead": "리더",
  "blk.s.api": "쿠폰 적용 · 일하는 중",
  "blk.s.db": "마이그레이션 · 답을 기다려요",
  "blk.s.lead": "리더 · 일 나누는 중",
  "blk.s.test": "검사 · 3개 실패",
  "c.activity.d": "질문, 실패, 끝난 일이 한 줄씩 쌓여요. 그 자리에서 답하거나 다시 시도할 수 있어요.",
  "c.activity.t": "활동 기록",
  "c.approve.d": "main에 merge·push 같은 단계는 내가 승인해야 진행돼요. 개발자가 아니어도 버튼 하나면 돼요.",
  "c.approve.t": "merge 전엔 내가 승인",
  "c.block.d": "누가 누구에게 일을 넘기는지 선으로 이어져 보여요.",
  "c.block.t": "일의 흐름",
  "c.delegate.d": "한 줄로 맡기면 리더가 나눠서 팀에게 넘겨요. 위험한 단계는 먼저 물어봐요.",
  "c.delegate.t": "일 맡기기",
  "c.install.d": "명령 한 줄로 켜면, 쓰던 에이전트를 알아서 찾아 우주에 띄워요.",
  "c.install.t": "설치부터 첫 화면까지",
  "c.office.d": "에이전트마다 행성이 하나씩 돌아요. 누가 일하고, 누가 내 답을 기다리는지 바로 보여요.",
  "c.office.t": "우주 보기",
  "c.tools.d": "설정 파일은 바꾸지 않아요. 찾을 수 있는 건 자동으로, 나머지는 클릭 몇 번이면 연결돼요.",
  "c.tools.t": "이미 쓰는 도구 그대로",
  "cells.title": "지켜보고.|연결하고.|맡기세요.",
  "coffee.final": "마음에 드셨나요? 개발자에게 커피 한 잔 사 주기",
  "coffee.long": "개발자에게 커피 사주기",
  "conn.add": "＋ 연결",
  "conn.claude": "세션을 자동으로 찾아요",
  "conn.codex": "세션 기록에서 찾아요",
  "conn.herdr": "하네스용 터미널",
  "conn.hook": "주소로 상태를 보내면 에이전트가 생겨요",
  "conn.hook.n": "웹훅",
  "conn.keys": "OpenAI · Anthropic 사용량",
  "conn.keys.n": "API 키",
  "conn.ollama": "내 컴퓨터에서 도는 모델",
  "conn.on": "연결됨",
  "demo.ask": "결제 화면에 쿠폰 적용 추가",
  "demo.askFoot": "리더 · 개발 · git 담당",
  "demo.split1": "쿠폰 적용 → checkout-api",
  "demo.split2": "할인 표시 → cart-ui",
  "demo.split3": "문서 → docs",
  "demo.waiting": "내 답을 기다리고 있어요",
  "feed.1m": "1분 전",
  "feed.4m": "4분 전",
  "feed.answer": "답하러 가기",
  "feed.assigned": "작업 1개를 docs에게 맡겼어요",
  "feed.block": "일의 흐름",
  "feed.composer": "무엇을 맡길까요?",
  "feed.details": "자세히",
  "feed.err": "테스트 128개 중 3개 실패 (checkout.spec.ts)",
  "feed.me": "결제 문서도 업데이트해 줘",
  "feed.now": "방금",
  "feed.ph": "예: \"결제 문서도 업데이트해 줘\"",
  "feed.q": "\"0042_orders 마이그레이션을 적용할까요? (y/n)\"",
  "feed.retry": "다시 시도",
  "feed.split": "일을 6개로 나눠 팀에게 맡겼어요 — 쿠폰 적용, 할인 표시, 마이그레이션…",
  "feed.you": "나",
  "final.c1": "Claude Code와 연결",
  "final.c2": "Codex와 연결",
  "final.c3": "하네스 켜기",
  "final.c4": "데모 보기",
  "final.req": "Node 20 이상 · macOS · Linux · Windows",
  "final.title": "당신의 AI 팀,|여기서 시작해요",
  "foot.block": "일의 흐름",
  "foot.bug": "버그 알리기",
  "foot.connect": "연결",
  "foot.guides": "가이드",
  "foot.harness": "하네스",
  "foot.install": "설치",
  "foot.office": "우주 보기",
  "foot.pricing": "가격",
  "foot.privacy": "개인정보",
  "foot.product": "제품",
  "foot.project": "프로젝트",
  "foot.startHarness": "하네스 시작하기",
  "foot.tag": "AI 에이전트가 일하는 모습을 작은 우주에서.",
  "foot.tm": "Claude Code는 Anthropic, PBC의, Codex는 OpenAI의, Ollama는 Ollama, Inc.의 상표예요. 그 밖의 이름도 각 소유자의 것이에요. {{NAME}}는 독립 프로젝트이고 이들과 제휴하거나 보증받지 않았어요.",
  "hero.copy": "복사",
  "hero.github": "GitHub에서 보기",
  "hero.lead": "이미 쓰고 있는 Claude Code·Codex 에이전트를 작은 우주에서 지켜보고, 한 줄로 일을 맡겨 보세요.",
  "hero.title": "AI 팀이 일하는 모습을|한눈에.",
  "merge.approve": "승인",
  "merge.approved": "승인했어요",
  "merge.branch": "feat/coupons · 작업 3개",
  "merge.done": "main에 merge했어요 ✓",
  "merge.gate": "내 승인 필요",
  "merge.review": "리뷰",
  "merge.tests": "테스트",
  "nav.connect": "연결",
  "nav.features": "기능",
  "nav.guides": "가이드",
  "nav.install": "설치하기",
  "nav.lang": "언어",
  "nav.pricing": "가격",
  "perk.1.d": "처음 100팀 (또는 v1.0까지), 구독하는 동안",
  "perk.1.t": "평생 가격 고정",
  "perk.2.d": "승인만 하는 팀원은 요금이 들지 않아요",
  "perk.2.t": "비개발자는 무료",
  "perk.3.d": "개발자 3명까지",
  "perk.3.t": "작은 팀은 무료",
  "plan.p.1": "Claude Code·Codex·Gemini CLI·Ollama·API 키·웹훅 자동 연결",
  "plan.p.2": "우주 보기 · 대시보드 · 기록",
  "plan.p.3": "하네스로 일 나눠 맡기기 (herdr)",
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
  "start.title": "몇 분이면 시작해요",
  "team.3": "모든 팀 30일 무료 체험",
  "team.badge": "곧 출시",
  "team.coffee": "또는 개발자에게 커피 사주기",
  "team.cta": "얼리버드 가격 예약하기",
  "team.per": " / 개발자 1명 · 한 달",
  "team.soon": "얼리버드 가격 예약 — 곧 열려요",
  "team.year": "또는 연 $60",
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
  "ask.title": "智能体一提问，|你马上知道",
  "blk.e.api": "优惠券",
  "blk.e.db": "迁移",
  "blk.lead": "主智能体",
  "blk.s.api": "优惠券 · 工作中",
  "blk.s.db": "迁移 · 等我回复",
  "blk.s.lead": "主智能体 · 正在拆分",
  "blk.s.test": "检查 · 3 个失败",
  "c.activity.d": "提问、失败和完成的工作逐条累积。可以当场回复或重试。",
  "c.activity.t": "动态",
  "c.approve.d": "合并到 main 或推送都要等你批准。非开发者同事也能一键批准。",
  "c.approve.t": "合并前由你批准",
  "c.block.d": "同一个团队，用区块和连线呈现，谁把工作交给谁一看便知。",
  "c.block.t": "区块视图",
  "c.delegate.d": "写一行就够了。主智能体会拆分给团队，遇到高风险步骤会先问你。",
  "c.delegate.t": "分派任务",
  "c.install.d": "一行命令。它会找到你已在用的智能体，让它们在空间站就座。",
  "c.install.t": "从安装到第一个办公室",
  "c.office.d": "每个会话都是坐在工位上的一颗星。谁在工作、谁在等你回复，一目了然。",
  "c.office.t": "办公室视图",
  "c.tools.d": "不会改动你的配置文件。能自动发现的自动连接，其余点几下即可。",
  "c.tools.t": "沿用你现有的工具",
  "cells.title": "观察。|连接。|分派。",
  "coffee.final": "喜欢吗？请开发者喝杯咖啡 ☕",
  "coffee.long": "请开发者喝杯咖啡",
  "conn.add": "＋ 连接",
  "conn.claude": "自动发现会话",
  "conn.codex": "读取会话记录",
  "conn.herdr": "团队工作窗格",
  "conn.hook": "发一个 POST 就会出现角色",
  "conn.hook.n": "Webhook",
  "conn.keys": "OpenAI · Anthropic 用量",
  "conn.keys.n": "API 密钥",
  "conn.ollama": "你电脑上的本地模型",
  "conn.on": "已连接",
  "demo.ask": "给结账页添加优惠券",
  "demo.askFoot": "主智能体 · 开发 · Git 管理",
  "demo.split1": "优惠券 → checkout-api",
  "demo.split2": "折扣显示 → cart-ui",
  "demo.split3": "文档 → docs",
  "demo.waiting": "正在等你回复",
  "feed.1m": "1 分钟前",
  "feed.4m": "4 分钟前",
  "feed.answer": "去回复",
  "feed.assigned": "已把 1 个任务交给 docs",
  "feed.block": "区块视图",
  "feed.composer": "要团队做什么？",
  "feed.details": "详情",
  "feed.err": "128 个测试中有 3 个失败 (checkout.spec.ts)",
  "feed.me": "也更新一下结账文档",
  "feed.now": "刚刚",
  "feed.ph": "例如：“也更新一下结账文档”",
  "feed.q": "“要应用迁移 0042_orders 吗？(y/n)”",
  "feed.retry": "重试",
  "feed.split": "已把工作拆成 6 个任务——优惠券、折扣、迁移…",
  "feed.you": "你",
  "final.c1": "连接 Claude Code",
  "final.c2": "连接 Codex",
  "final.c3": "开启 harness",
  "final.c4": "查看演示办公室",
  "final.req": "Node 20+ · macOS · Linux · Windows",
  "final.title": "你的 AI 团队，|从这里开始。",
  "foot.block": "区块视图",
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
  "hero.lead": "在像素太空站里查看你已在使用的 Claude Code 和 Codex 智能体，并用区块给它们分派任务。",
  "hero.title": "一眼看清|你的 AI 团队如何工作。",
  "merge.approve": "批准",
  "merge.approved": "已批准",
  "merge.branch": "feat/coupons · 3 个任务",
  "merge.done": "已合并到 main ✓",
  "merge.gate": "待你批准",
  "merge.review": "审查",
  "merge.tests": "测试",
  "nav.connect": "连接",
  "nav.features": "功能",
  "nav.guides": "指南",
  "nav.install": "安装",
  "nav.lang": "语言",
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
  "start.title": "几分钟即可上手",
  "team.3": "所有团队 30 天免费试用",
  "team.badge": "即将推出",
  "team.coffee": "或者请开发者喝杯咖啡",
  "team.cta": "预约抢先体验价",
  "team.per": " / 开发者 / 月",
  "team.soon": "预约抢先体验价——即将开放",
  "team.year": "或 $60 / 年",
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
  "ask.title": "エージェントが質問したら、|すぐわかる",
  "blk.e.api": "クーポン",
  "blk.e.db": "マイグレーション",
  "blk.lead": "リーダー",
  "blk.s.api": "クーポン · 作業中",
  "blk.s.db": "マイグレーション · 返事待ち",
  "blk.s.lead": "リーダー · 振り分け中",
  "blk.s.test": "チェック · 3 件失敗",
  "c.activity.d": "質問・失敗・完了が一行ずつ積み重なります。その場で返答や再試行ができます。",
  "c.activity.t": "アクティビティ",
  "c.approve.d": "main へのマージやプッシュは、あなたの承認を待ちます。開発者でないメンバーもボタン一つで承認できます。",
  "c.approve.t": "マージ前にあなたが承認",
  "c.block.d": "同じチームをブロックと線で。誰が誰に仕事を渡しているかが見えます。",
  "c.block.t": "ブロック表示",
  "c.delegate.d": "一行書くだけ。リーダーがチームに振り分け、危険な手順の前にはあなたに確認します。",
  "c.delegate.t": "仕事を任せる",
  "c.install.d": "コマンド一行で起動。いま使っているエージェントを見つけて、ステーションに座らせます。",
  "c.install.t": "インストールから最初のオフィスまで",
  "c.office.d": "セッションごとに星のキャラクターがデスクに座ります。誰が作業中で、誰があなたの返事を待っているかがすぐわかります。",
  "c.office.t": "オフィス表示",
  "c.tools.d": "設定ファイルは書き換えません。見つかるものは自動で、残りは数クリックでつながります。",
  "c.tools.t": "いまのツールのままで",
  "cells.title": "見守る。|つなぐ。|任せる。",
  "coffee.final": "気に入ったら、開発者にコーヒーを一杯 ☕",
  "coffee.long": "開発者にコーヒーをおごる",
  "conn.add": "＋ 接続",
  "conn.claude": "セッションを自動で検出",
  "conn.codex": "セッション履歴を読み取り",
  "conn.herdr": "チームの作業ペイン",
  "conn.hook": "POST 一回でキャラクターが登場",
  "conn.hook.n": "Webhook",
  "conn.keys": "OpenAI · Anthropic の使用量",
  "conn.keys.n": "API キー",
  "conn.ollama": "手元のマシンのローカルモデル",
  "conn.on": "接続済み",
  "demo.ask": "チェックアウトにクーポンを追加",
  "demo.askFoot": "リーダー · 開発 · Git 管理",
  "demo.split1": "クーポン → checkout-api",
  "demo.split2": "割引表示 → cart-ui",
  "demo.split3": "ドキュメント → docs",
  "demo.waiting": "あなたの返事を待っています",
  "feed.1m": "1 分前",
  "feed.4m": "4 分前",
  "feed.answer": "返事をする",
  "feed.assigned": "1 件のタスクを docs に任せました",
  "feed.block": "ブロック表示",
  "feed.composer": "チームに何を任せますか？",
  "feed.details": "詳細",
  "feed.err": "128 件中 3 件のテストが失敗 (checkout.spec.ts)",
  "feed.me": "チェックアウトのドキュメントも更新して",
  "feed.now": "たった今",
  "feed.ph": "例：「チェックアウトのドキュメントも更新して」",
  "feed.q": "「マイグレーション 0042_orders を適用しますか？(y/n)」",
  "feed.retry": "再試行",
  "feed.split": "作業を 6 つのタスクに分けました——クーポン、割引、マイグレーション…",
  "feed.you": "あなた",
  "final.c1": "Claude Code と接続",
  "final.c2": "Codex と接続",
  "final.c3": "ハーネスをオン",
  "final.c4": "デモオフィスを見る",
  "final.req": "Node 20 以上 · macOS · Linux · Windows",
  "final.title": "あなたの AI チームは、|ここから。",
  "foot.block": "ブロック表示",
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
  "hero.lead": "いま使っている Claude Code や Codex のエージェントをピクセルの宇宙ステーションで見守り、ブロックで仕事を任せましょう。",
  "hero.title": "AI チームの働きを、|ひと目で。",
  "merge.approve": "承認",
  "merge.approved": "承認済み",
  "merge.branch": "feat/coupons · タスク 3 件",
  "merge.done": "main にマージしました ✓",
  "merge.gate": "要承認",
  "merge.review": "レビュー",
  "merge.tests": "テスト",
  "nav.connect": "連携",
  "nav.features": "機能",
  "nav.guides": "ガイド",
  "nav.install": "インストール",
  "nav.lang": "言語",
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
  "start.title": "数分で使い始められます",
  "team.3": "すべてのチームに 30 日間の無料トライアル",
  "team.badge": "近日公開",
  "team.coffee": "または開発者にコーヒーをおごる",
  "team.cta": "早期割引価格を予約",
  "team.per": " / 開発者 / 月",
  "team.soon": "早期割引価格を予約 — 近日受付開始",
  "team.year": "または年 $60",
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
// EN is the HTML itself; keys that only appear after a state change are added here.
const EN = { 'team.cta': 'Reserve early-bird pricing', 'team.soon': 'Reserve early-bird pricing — coming soon', 'works.more': '+{n} more' };
const DICT = { en: EN, ko: KO, zh: ZH, ja: JA };
const HTML_LANG = { en: 'en', ko: 'ko', zh: 'zh-Hans', ja: 'ja' };
// <title> per language (qa-17 C4); en = the one in index.html
const TITLE = { en: document.title, ko: '{{NAME}} — AI 팀이 일하는 모습을 한눈에', zh: '{{NAME}} — 一眼看清你的 AI 团队如何工作', ja: '{{NAME}} — AI チームの働きを、ひと目で' };
const COPIED = { en: 'Copied', ko: '복사했어요', zh: '已复制', ja: 'コピーしました' };

const root = document.documentElement;
const sel = document.getElementById('lang');
const reserve = document.getElementById('reserve');
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let lang = 'en';

document.querySelectorAll('[data-i18n]').forEach((el) => { if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.innerHTML; });
// '|' marks a phrase break: each part becomes <span class="br"> (block on wide screens, inline on narrow ones; see styles.css)
const JOIN = { en: ' ', ko: ' ', zh: '', ja: '' };
// "+N more" on the Works with row: N = working connectors in the popover that aren't in the row (marked data-x in index.html)
const MORE_N = String(document.querySelectorAll('#works-pop [data-x]').length);
const t = (key) => { let v = DICT[lang][key] ?? EN[key]; if (typeof v === 'string') v = v.replace('{n}', MORE_N); return typeof v === 'string' && v.includes('|') ? v.split('|').map((p) => `<span class="br">${p}</span>`).join(JOIN[lang]) : v; };

// early-bird form: the URL lives only in the button's data-form-url; empty → non-clickable "coming soon"
const formUrl = (reserve.dataset.formUrl || '').trim();
if (/^https:\/\/\S+$/.test(formUrl)) {
  reserve.href = formUrl;
  reserve.target = '_blank';
  reserve.rel = 'noopener noreferrer';
  reserve.removeAttribute('aria-disabled');
  reserve.dataset.i18n = 'team.cta';
}

// connections list: a second copy of the rows makes the upward loop seamless (the whole picture is aria-hidden)
const track = document.querySelector('.track');
if (track) [...track.children].forEach((row) => track.append(row.cloneNode(true)));

// typing loops: the typed width and the number of steps follow the text, so every language types to its own end
function measureTyping() {
  document.querySelectorAll('.type').forEach((el) => {
    el.style.setProperty('--n', String(Math.max(1, Array.from(el.textContent.trim()).length)));
    const r = document.createRange(); r.selectNodeContents(el);
    el.style.setProperty('--tw', `${Math.ceil(r.getBoundingClientRect().width) + 3}px`);
  });
}

// activity feed: how far the message stack scrolls up at rest (m3 newest; 0 unless the cell is narrow) and when "You" (m4)
// and the lead reply (m5) arrive, so the newest message ends 12px above the composer at any width / language
// (offsets ignore the running transform)
const feed = document.querySelector('.feed');
function measureFeed() {
  if (!feed || reduce) return;
  const stack = feed.querySelector('.stack'), composer = feed.querySelector('.composer');
  const room = composer.offsetTop - stack.offsetTop - 12; // .stack is positioned, so message offsets are relative to it
  for (const n of [3, 4, 5]) {
    const m = feed.querySelector(`.m${n}`);
    stack.style.setProperty(`--lift${n}`, `${Math.max(0, Math.ceil(m.offsetTop + m.getBoundingClientRect().height - room))}px`);
  }
}
if (feed && 'ResizeObserver' in window) new ResizeObserver(measureFeed).observe(feed);

// hero poster follows the language (KO render for ko, EN render for en/zh/ja); motion.js swaps the video on 'langchange'
const poster = document.getElementById('hero-poster');
const heroBase = (l) => { const d = document.getElementById('demo'); return d ? (l === 'ko' ? d.dataset.heroKo : d.dataset.heroEn) : ''; };

function setLang(l) {
  lang = Object.hasOwn(DICT, l) ? l : 'en'; // own keys only (sec-12 S12-1: no inherited 'constructor' from storage)
  root.lang = HTML_LANG[lang];
  document.title = TITLE[lang] ?? TITLE.en;
  sel.value = lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => { const v = t(el.dataset.i18n); if (el.innerHTML !== v) el.innerHTML = v; });
  if (poster) { const src = `${heroBase(lang)}.jpg`.replace('hero-demo', 'hero-poster'); if (!poster.src.endsWith(src)) poster.src = src; }
  measureTyping(); measureFeed();
  document.dispatchEvent(new CustomEvent('langchange', { detail: { lang, hero: heroBase(lang) } }));
  try { localStorage.setItem('lang', lang); } catch { /* storage blocked: choice lasts this visit only */ }
}
sel.addEventListener('change', () => setLang(sel.value));
window.omaLang = () => lang;

// copy: Clipboard API when allowed; otherwise select the text (and try the legacy copy command) — never throws.
// Success: icon morphs to a check, label says "Copied" for 1.6 s.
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

// Block view board (400×300) shrinks to fit narrow cells
const board = document.querySelector('.bg-box');
if (board && 'ResizeObserver' in window) {
  new ResizeObserver(([e]) => board.style.setProperty('--s', String(Math.min(1, (e.contentRect.width - 8) / 400)))).observe(board.parentElement);
}

// CSS loops pause while their cell is off screen (brief-16 3-11)
if ('IntersectionObserver' in window && !reduce) {
  const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle('off', !e.isIntersecting)), { rootMargin: '80px 0px' });
  document.querySelectorAll('.anim').forEach((el) => { el.classList.add('off'); io.observe(el); });
}

// reduced motion: the logo ring still changes colour on hover, but its gradient doesn't drift (SMIL ignores the CSS rule)
if (reduce) document.querySelectorAll('.logo animateTransform').forEach((a) => a.remove());

// English unless the visitor picked a language before (saved choice); the browser language isn't followed
let saved = null;
try { saved = localStorage.getItem('lang'); } catch { /* ignore */ }
setLang(saved || 'en');
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measureTyping(); measureFeed(); });
