// {{NAME}} landing v2 (design brief-5) — language switch, phrase breaks, copy buttons, early-bird link, mobile menu. No network, no cookies; the language choice is kept in localStorage only.
'use strict';

const KO = {
  'skip': '본문으로 건너뛰기',
  'nav.features': '기능', 'nav.privacy': '개인정보 보호', 'nav.teams': '팀',
  'hero.copy': '복사', 'hero.github': '★ GitHub에서 스타 주기',
  'feat.sub': '지금 쓰는 도구 그대로. 계정도 클라우드도 필요 없어요.',
  'f1.t': '오피스 보기', 'f1.d': '세션마다 별 요정이 책상에 앉아요. 입력이 필요하거나 오류가 난 에이전트를 한눈에 보고, 클릭하면 지금 하는 일과 토큰·비용을 볼 수 있어요.',
  'f2.t': 'git 모니터링', 'f2.d': '저장소마다 정거장 하나. 브랜치, 커밋하지 않은 변경 사항, CI 상태, 세션이 수정한 파일과 커밋까지 한눈에 봐요. fetch·브랜치 전환·커밋·푸시·PR 같은 작업은 항상 내 확인을 받은 뒤에 실행해요.',
  'f3.t': '하네스로 나눠 맡기기', 'f3.d': '목표를 주면 리더 에이전트가 herdr에서 실행 중인 에이전트들에게 일을 나눠 주고, 위험한 단계는 내가 승인해요. 일을 넘겨주는 모습이 오피스 안에서 그대로 보여요.',
  'f4.t': '다른 하네스와 함께', 'f4.d': '이미 다른 하네스나 터미널 멀티플렉서를 쓰고 있나요? {{NAME}}는 그 흐름을 가로채지 않고 함께 동작해요. 서로 부딪히면 원인과 해결 방법을 알려 줘요.', 'priv.sub': '{{NAME}}는 로컬 웹앱이에요. 코드, 프롬프트, 대화 기록은 내 컴퓨터에 머물러요.',
  'priv.1': '이미 있는 에이전트 로그(Claude Code, Codex)는 <b>읽기만</b> 해요.', 'priv.2': '<b>API 키는 로컬에만</b>, 나만 읽을 수 있는 설정 파일에 저장해요.', 'priv.3': '기본적으로 <b>통계를 보내지 않아요</b>. 이 웹사이트에도 추적기나 쿠키가 없어요.', 'priv.4': 'AGPL-3.0 <b>오픈소스</b> — 무엇을 하는지 직접 확인할 수 있어요.',
  'team.3': '모든 팀 30일 무료 체험', 'team.per': ' / 개발자 1명 / 월', 'team.year': '또는 연 $60', 'team.cta': '얼리버드 가격 예약하기', 'team.soon': '얼리버드 가격 예약 — 곧 열려요',
  'foot.privacy': '개인정보 보호',
  'foot.bug': '버그 제보',
  'foot.tm': 'Claude Code는 Anthropic, PBC의, Codex는 OpenAI의, Ollama는 Ollama, Inc.의 상표입니다. 그 밖의 이름도 각 소유자의 것입니다. {{NAME}}는 독립 프로젝트이며 이들과 제휴하거나 보증받지 않았습니다.',
  // v2 (brief-5): new keys + phrase breaks ('|')
  "nav.lang": "언어",
  "hero.title": "<span class=\"dim\">{{NAME}}.</span> AI 에이전트가|일하는 모습을 보세요.",
  "dock.tag": "실시간 · 에이전트 7 · 대기 1",
  "works.label": "함께 쓰는 도구",
  'works.more': '+{n}개 더', 'wp.cli': 'CLI 에이전트', 'wp.local': '로컬 모델', 'wp.cloud': '클라우드 API', 'wp.mux': '터미널 멀티플렉서', 'wp.hook': '그 밖에', 'wp.req': '커넥터 요청하기 ↗',
  "feat.eyebrow": "기능",
  "feat.title": "<span class=\"dim\">모든 에이전트를</span>|한 오피스에서.",
  "priv.eyebrow": "개인정보 보호",
  "priv.title": "아무것도 내 컴퓨터|밖으로 나가지 않아요.",
  "final.title": "<span class=\"dim\">시작은</span> 한 줄이면 돼요.",
  // dev2-11: coffee button, reshot feature image
  'coffee.long': '개발자에게 커피 사주기', 'team.coffee': '또는 개발자에게 커피 사주기',
  'hero.alt': '에이전트 하나하나가 책상에 앉은 작은 캐릭터예요: {{NAME}} 정거장 오피스: 책상에서 타이핑하는 별 요정 에이전트들, 입력을 기다리며 ?를 띄운 에이전트, 빨간 ! 오류가 난 에이전트, 수족관 위 관제 콘솔에서 쉬는 에이전트들, 왼쪽의 에어록.',
  'f4.alt': '휴게 공간: 쉬는 에이전트들이 운영 보드 아래, 수족관 위의 관제 콘솔에 모여 있어요.',
  // dev2-12: positioning (design + business review)
  'f5.d': '에이전트마다 무슨 일을 하는지, 누가 나를 기다리는지, 어디서 막혔는지 한 화면에서 보여요. 터미널을 오가거나 설정 파일을 배우지 않아도 위험한 단계를 승인할 수 있어요.',
  'f5.alt': '에이전트 하나는 ?를, 하나는 오류를 띄운 오피스와, 어떤 에이전트가 왜 나를 기다리는지 알려 주는 대시보드 카드.',
  // dev-33 (brief-8): hero lead, plan cards, perks (dev-35: states + fine print removed)
  'hero.lead': '이미 쓰고 있는 <b>Claude Code·Codex</b> 에이전트들을 노코드 툴로 편하게 관리하세요.',
  'f5.t': '코드를 몰라도 친근하게', 'team.eyebrow': '팀', 'team.badge': '곧 출시',
  'team.title': '팀 전체가<br><span class="grad">하나의 오피스에서.</span>', 'team.lead': '모두의 에이전트를 한곳에서 보고, 예산은 함께 쓰고, 승인은 개발자가 아닌 팀원도 할 수 있어요.', 'plan.p.name': '개인',
  'plan.p.desc': '지금 바로, 내 컴퓨터에서.', 'plan.p.price': '무료', 'plan.p.sub': '오픈 소스 · 계정 필요 없음',
  'plan.p.1': 'Claude Code·Codex·Ollama·API 키·웹훅 자동 연결', 'plan.p.2': '정거장 오피스·대시보드·작업 그래프', 'plan.p.3': '하네스로 일 나눠 맡기기 (herdr)',
  'plan.p.cta': 'GitHub에서 보기', 'plan.p.note': '1분이면 설치 · 계정 필요 없음', 'plan.p.guide': '설치 방법 보기 →', 'plan.t.name': '팀', 'plan.t.desc': '얼리버드 · 결제는 나중에',
  'plan.t.1': '함께 쓰는 오피스', 'plan.t.2': '팀 비용과 예산', 'plan.t.3': '개발자가 아닌 팀원의 승인',
  'plan.t.4': '충돌 진단', 'perk.1.t': '평생 가격 고정', 'perk.1.d': '처음 100팀 (또는 v1.0까지), 구독하는 동안',
  'perk.2.t': '비개발자는 무료', 'perk.2.d': '승인만 하는 팀원은 요금이 들지 않아요', 'perk.3.t': '3명 이하 팀 무료',
  'perk.3.d': '개발자 3명 이하',
};
const ZH = {
  'skip': '跳到正文',
  'nav.features': '功能', 'nav.privacy': '隐私', 'nav.teams': '团队',
  'hero.copy': '复制', 'hero.github': '★ 在 GitHub 上加星',
  'feat.sub': '沿用你现有的工具。无需账号，无需云端。',
  'f1.t': '查看办公室', 'f1.d': '每个会话都是坐在工位上的星之精灵。一眼看出谁需要输入、谁出错了——点击即可查看它在做什么、token 用量和费用。',
  'f2.t': '监控 git', 'f2.d': '每个仓库就是一座空间站。分支、未提交的改动、CI，以及每个会话改过的文件和提交——还有执行前一定会先征求你确认的安全操作（fetch、切换分支、commit、push、创建 PR）。',
  'f3.t': '用 harness 分派任务', 'f3.d': '给出目标，由主智能体拆分任务交给在 herdr 中运行的其他智能体，高风险步骤由你批准。交接过程就在地板上发生。',
  'f4.t': '与其他工具共存', 'f4.d': '已经在用别的 harness 或终端复用器？{{NAME}} 与它并行工作，不会接管。智能体之间发生冲突时，它会指出冲突并告诉你如何解决。', 'priv.sub': '{{NAME}} 是本地 Web 应用。你的代码、提示词和对话记录都留在你的电脑上。',
  'priv.1': '对你已有的智能体日志（Claude Code、Codex）<b>只读</b>访问。', 'priv.2': '<b>API 密钥只存本地</b>，保存在只有你能读取的配置文件中。', 'priv.3': '默认<b>不收集任何统计</b>。本网站也没有追踪器或 Cookie。', 'priv.4': '基于 AGPL-3.0 <b>开源</b>——它做了什么，你都能看到。',
  'team.3': '所有团队 30 天免费试用', 'team.per': ' / 开发者 / 月', 'team.year': '或 $60 / 年', 'team.cta': '预约抢先体验价', 'team.soon': '预约抢先体验价——即将开放',
  'foot.privacy': '隐私',
  'foot.bug': '报告问题',
  'foot.tm': 'Claude Code 是 Anthropic, PBC 的商标，Codex 是 OpenAI 的商标，Ollama 是 Ollama, Inc. 的商标。其他名称均归各自所有者所有。{{NAME}} 是独立项目，与上述公司无关联，也未获其认可。',
  // v2 (brief-5): new keys + phrase breaks ('|')
  "nav.lang": "语言",
  "hero.title": "<span class=\"dim\">{{NAME}}.</span> 看你的|AI 智能体工作。",
  "dock.tag": "实时 · 7 个智能体 · 1 个等待中",
  "works.label": "支持",
  'works.more': '另外 {n} 个', 'wp.cli': 'CLI 代理', 'wp.local': '本地模型', 'wp.cloud': '云 API', 'wp.mux': '终端复用器', 'wp.hook': '其他', 'wp.req': '申请新的连接器 ↗',
  "feat.eyebrow": "功能",
  "feat.title": "<span class=\"dim\">所有智能体，</span>|一个办公室。",
  "priv.eyebrow": "隐私",
  "priv.title": "任何数据都不会|离开你的电脑。",
  "final.title": "<span class=\"dim\">只需</span>一行命令即可开始。",
  'coffee.long': '请开发者喝杯咖啡', 'team.coffee': '或者请开发者喝杯咖啡',
  'hero.alt': '每个智能体都是坐在工位上的小角色：{{NAME}} 空间站办公室：星之精灵智能体在工位上打字，一个举着 ? 等待输入，一个显示红色 ! 错误，空闲的在水族箱上方的控制台旁休息，左侧是气闸。',
  'f4.alt': '休息区：空闲的智能体停靠在运营看板下方、水族箱上方的控制台旁。',
  'f5.d': '每个智能体在做什么、谁在等你、哪里出错，一屏看清。无需在终端间来回切换或学习配置文件，就能批准高风险步骤。',
  'f5.alt': '办公室里一个智能体举着 ?、一个出错了，旁边的仪表盘卡片写明哪个智能体在等你以及原因。',
  // dev-33 (brief-8): hero lead, plan cards, perks (dev-35: states + fine print removed)
  'hero.lead': '用无代码工具，轻松管理你已在使用的 <b>Claude Code 和 Codex</b> 智能体。',
  'f5.t': '不懂代码也很亲切', 'team.eyebrow': '团队', 'team.badge': '即将推出',
  'team.title': '整个团队，<br><span class="grad">一个办公室。</span>', 'team.lead': '所有人的智能体集中一处，预算共享，非开发者同事也能审批。', 'plan.p.name': '个人',
  'plan.p.desc': '现在就能用，在你的电脑上。', 'plan.p.price': '免费', 'plan.p.sub': '开源 · 无需账号',
  'plan.p.1': '自动连接 Claude Code、Codex、Ollama、API 密钥、Webhook', 'plan.p.2': '太空站办公室、仪表盘、任务图', 'plan.p.3': '用 harness 分派任务（herdr）',
  'plan.p.cta': '在 GitHub 查看', 'plan.p.note': '一分钟安装 · 无需账号', 'plan.p.guide': '安装方法 →', 'plan.t.name': '团队', 'plan.t.desc': '早鸟价 · 现在无需付款',
  'plan.t.1': '共享办公室', 'plan.t.2': '团队费用与预算', 'plan.t.3': '非开发者同事审批',
  'plan.t.4': '冲突诊断', 'perk.1.t': '终身锁定价格', 'perk.1.d': '前 100 个团队（或至 v1.0），订阅期间有效',
  'perk.2.t': '非开发者免费', 'perk.2.d': '只负责审批的成员不收费', 'perk.3.t': '小团队免费',
  'perk.3.d': '开发者不超过 3 人的团队',
};
const JA = {
  'skip': '本文へスキップ',
  'nav.features': '機能', 'nav.privacy': 'プライバシー', 'nav.teams': 'チーム',
  'hero.copy': 'コピー', 'hero.github': '★ GitHub でスター',
  'feat.sub': 'いまのツールのまま。アカウントもクラウドも不要です。',
  'f1.t': 'オフィスを見る', 'f1.d': 'セッションごとに星の精がデスクに座ります。入力待ちやエラーがひと目でわかり、クリックすれば作業内容・トークン・コストを確認できます。',
  'f2.t': 'git をモニタリング', 'f2.d': 'リポジトリごとにひとつのステーション。ブランチ、未コミットの変更、CI、各セッションが触ったファイルとコミットまで。fetch・ブランチ切り替え・コミット・プッシュ・PR 作成などの操作は、必ずあなたの確認を取ってから実行します。',
  'f3.t': 'ハーネスで任せる', 'f3.d': 'ゴールを渡すと、リードエージェントがタスクに分けて herdr で動く他のエージェントに割り振り、危険な手順はあなたが承認します。引き継ぎの様子がフロアで見えます。',
  'f4.t': '他のツールと共存', 'f4.d': 'すでに別のハーネスやマルチプレクサを使っていますか？{{NAME}} は乗っ取らずに一緒に動きます。エージェント同士がぶつかったときは、競合とその解決方法を示します。', 'priv.sub': '{{NAME}} はローカルの Web アプリです。コード、プロンプト、会話履歴はあなたのコンピューターに残ります。',
  'priv.1': '既存のエージェントログ（Claude Code、Codex）は<b>読み取りのみ</b>。', 'priv.2': '<b>API キーはローカルのみ</b>、あなただけが読める設定ファイルに保存。', 'priv.3': 'デフォルトで<b>テレメトリなし</b>。このサイトにもトラッカーや Cookie はありません。', 'priv.4': 'AGPL-3.0 の<b>オープンソース</b> — 何をしているか確かめられます。',
  'team.3': 'すべてのチームに 30 日間の無料トライアル', 'team.per': ' / 開発者 / 月', 'team.year': 'または年 $60', 'team.cta': '早期割引価格を予約', 'team.soon': '早期割引価格を予約 — 近日受付開始',
  'foot.privacy': 'プライバシー',
  'foot.bug': 'バグを報告',
  'foot.tm': 'Claude Code は Anthropic, PBC の、Codex は OpenAI の、Ollama は Ollama, Inc. の商標です。その他の名称もそれぞれの所有者に帰属します。{{NAME}} は独立したプロジェクトであり、これらの企業と提携しておらず、承認も受けていません。',
  // v2 (brief-5): new keys + phrase breaks ('|')
  "nav.lang": "言語",
  "hero.title": "<span class=\"dim\">{{NAME}}.</span> AI エージェントが|働く姿を見よう。",
  "dock.tag": "ライブ · エージェント 7 · 待機 1",
  "works.label": "対応ツール",
  'works.more': 'ほか {n} 件', 'wp.cli': 'CLI エージェント', 'wp.local': 'ローカルモデル', 'wp.cloud': 'クラウド API', 'wp.mux': 'ターミナルマルチプレクサ', 'wp.hook': 'その他', 'wp.req': 'コネクタをリクエスト ↗',
  "feat.eyebrow": "機能",
  "feat.title": "<span class=\"dim\">すべてのエージェントを</span>|ひとつのオフィスに。",
  "priv.eyebrow": "プライバシー",
  "priv.title": "何もあなたのマシンの|外に出ません。",
  "final.title": "<span class=\"dim\">はじめるのは</span>コマンド 1 行。",
  'coffee.long': '開発者にコーヒーをおごる', 'team.coffee': 'または開発者にコーヒーをおごる',
  'hero.alt': 'エージェントひとりひとりが、デスクに座る小さなキャラクターです：{{NAME}} のステーションオフィス：デスクでタイピングする星の精のエージェント、入力待ちで ? を掲げるエージェント、赤い ! のエラーが出たエージェント、アクアリウムの上のコントロールコンソールで休むエージェントたち、左側のエアロック。',
  'f4.alt': '休憩エリア：待機中のエージェントが、運用ボードの下、アクアリウムの上にあるコントロールコンソールに集まっています。',
  'f5.d': 'どのエージェントが何をしているか、誰があなたを待っているか、どこで止まったかを1画面で。ターミナルを行き来したり設定ファイルを覚えたりせずに、危ない手順を承認できます。',
  'f5.alt': '? を掲げたエージェントとエラーのエージェントがいるオフィスと、どのエージェントがなぜあなたを待っているかを示すダッシュボードのカード。',
  // dev-33 (brief-8): hero lead, plan cards, perks (dev-35: states + fine print removed)
  'hero.lead': 'いま使っている <b>Claude Code・Codex</b> のエージェントを、ノーコードツールで手軽に管理。',
  'f5.t': 'コードを知らなくても、やさしく', 'team.eyebrow': 'チーム', 'team.badge': '近日公開',
  'team.title': 'チーム全員で、<br><span class="grad">ひとつのオフィスを。</span>', 'team.lead': 'みんなのエージェントを一か所に、予算は共通で、承認は開発者でないメンバーにも。', 'plan.p.name': '個人',
  'plan.p.desc': '今すぐ、あなたのPCで。', 'plan.p.price': '無料', 'plan.p.sub': 'オープンソース · アカウント不要',
  'plan.p.1': 'Claude Code・Codex・Ollama・APIキー・Webhookを自動接続', 'plan.p.2': 'ステーションのオフィス・ダッシュボード・タスクグラフ', 'plan.p.3': 'ハーネスで仕事を任せる（herdr）',
  'plan.p.cta': 'GitHubで見る', 'plan.p.note': '1分でインストール · アカウント不要', 'plan.p.guide': 'インストール方法 →', 'plan.t.name': 'チーム', 'plan.t.desc': '早期割引 · 今は支払い不要',
  'plan.t.1': '共有オフィス', 'plan.t.2': 'チームのコストと予算', 'plan.t.3': '開発者でないメンバーの承認',
  'plan.t.4': '競合の診断', 'perk.1.t': '価格をずっと固定', 'perk.1.d': '先着100チーム（またはv1.0まで）、購読中',
  'perk.2.t': '非開発者は無料', 'perk.2.d': '承認だけするメンバーには料金がかかりません', 'perk.3.t': '小さなチームは無料',
  'perk.3.d': '開発者3人以下のチーム',
};
// EN is the HTML itself; keys that only appear after a state change are added here.
const EN = { 'team.cta': 'Reserve early-bird pricing', 'team.soon': 'Reserve early-bird pricing — coming soon', 'works.more': '+{n} more' };
const DICT = { en: EN, ko: KO, zh: ZH, ja: JA };
const HTML_LANG = { en: 'en', ko: 'ko', zh: 'zh-Hans', ja: 'ja' };
const COPIED = { en: 'Copied', ko: '복사됨', zh: '已复制', ja: 'コピーしました' };

const root = document.documentElement;
const sel = document.getElementById('lang');

const reserve = document.getElementById('reserve');
let lang = 'en';

document.querySelectorAll('[data-i18n]').forEach((el) => { if (!(el.dataset.i18n in EN)) EN[el.dataset.i18n] = el.innerHTML; });
document.querySelectorAll('[data-i18n-alt]').forEach((el) => { EN[el.dataset.i18nAlt] = el.alt; });
// '|' marks a phrase break: each part becomes <span class="br"> (block on wide screens, inline on narrow ones; see styles.css)
const JOIN = { en: ' ', ko: ' ', zh: '', ja: '' };
// "+N more" on the Works with row: N = connectors in the popover that aren't in the row (marked data-x in index.html)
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

function setLang(l) {
  lang = DICT[l] ? l : 'en';
  root.lang = HTML_LANG[lang];
  sel.value = lang;
  // unchanged text keeps its nodes, so the hero entrance animation doesn't restart
  document.querySelectorAll('[data-i18n]').forEach((el) => { const v = t(el.dataset.i18n); if (el.innerHTML !== v) el.innerHTML = v; });
  document.querySelectorAll('[data-i18n-alt]').forEach((el) => { el.alt = t(el.dataset.i18nAlt); });
  try { localStorage.setItem('lang', lang); } catch { /* storage blocked: choice lasts this visit only */ }
}
sel.addEventListener('change', () => setLang(sel.value));

// copy: Clipboard API when allowed; otherwise select the text (and try the legacy copy command) — never throws.
// Success: icon morphs to a check, label says "Copied" for 1.6 s, the box border flashes once.
function wireCopy(btn, code) {
  if (!btn || !code) return;
  const label = btn.querySelector('span');
  const box = btn.parentElement;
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
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash'); // restart the flash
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
  window.matchMedia('(min-width: 960px)').addEventListener('change', (e) => { if (e.matches) close(false); });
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

// English unless the visitor picked a language before (saved choice); the browser language isn't followed
let saved = null;
try { saved = localStorage.getItem('lang'); } catch { /* ignore */ }
setLang(saved || 'en');
