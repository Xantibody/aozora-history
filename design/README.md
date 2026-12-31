# ダッシュボード刷新の候補

バックエンドの修正をリリースしたあと、フロントエンドのリファクタに合わせて見た目も組み直す。
その前に方向を3つ並べ、どれで進めるかを決められるようにしておく。
各案のデスクトップ・モバイル・コンポーネントのモックは、このディレクトリを足したPRに載せたキャンバスにある。

ここにあるのは選ぶための材料だけで、拡張のビルドには入らない(`build.js` は `src/` しか読まない)。

## 3案とも守ること

いまの画面がコメントで説明している決まりは、どの案でも変えない。

- 色が意味を持つのは口座色(Okabe-Ito の6色)だけ。入金・出金を赤・緑で分けない
- 文字は載る面の上で 4.5:1 以上
- グラフの中に文字を置かない。値は図の外に出す
- 同期状態や警告のアイコンは必ず文字と併記する
- 押せるものは 44px 以上。狭い幅では下部のタブバーで切り替える
- Webフォントは使わない(システムフォント)。アイコンは Lucide から写して同梱する

## 案A 台帳

いまのトークン(`src/dashboard/dom.ts`)をそのまま使い、置き方だけを変える。
口座チップの横スクロールをやめて左レールに常設し、ログを日ごとの表で読む。

| 部品          | いまの実装                  | 変わること                                                 |
| ------------- | --------------------------- | ---------------------------------------------------------- |
| AccountRail   | `account-strip.ts`          | チップを縦の一覧に。残高と構成比の帯を添え、複数選択できる |
| LedgerTable   | `log-row.ts` / `log-tab.ts` | カードを `<table>` の行に。時刻・種類・内容・金額の4列     |
| KpiCard       | `accounts-tab.ts` の KPI    | 入金・出金・口座間の振替をログの上に出す                   |
| SyncStatus    | `header.ts`                 | 4つの状態をレールの下にまとめる                            |
| RecordedToast | `src/comment-prompt.ts`     | 見た目だけ揃える                                           |

移行の手間は3案でいちばん小さい。

## 案B 通帳

口座ごとの通帳を主にする。お引出し・お預入れを列で分け、差引残高を行ごとに出す。
符号に頼らずに向きが読め、記帳(残高スナップショット)も通帳の1行として並ぶ。

| 部品         | いまの実装         | 変わること                                                |
| ------------ | ------------------ | --------------------------------------------------------- |
| AccountTab   | `account-strip.ts` | 通帳のインデックスのようなタブ。合計も1枚のタブとして扱う |
| PassbookLine | `log-row.ts`       | 月日・摘要・お引出し・お預入れ・差引残高・メモの6列       |
| MonthSummary | `accounts-tab.ts`  | 選んだ口座の預入れ・引出しの月計                          |
| BalanceSpark | `trend-panel.ts`   | 選んだ口座だけの推移。両端の値は図の外                    |

古い順に並べるため、新しい順に100件ずつ足す `paging.ts` の向きを変える必要がある。
合計の通帳では口座間の振替が残高を動かさない行になり、その見せ方も決める。

## 案C 配分

合計と口座の配分を先に見せる「ホーム」を足し、モバイルを主にする。
口座間の流れと外への支払いを、組み合わせ・相手先ごとに集計して長さで見せる。

| 部品          | いまの実装                          | 変わること                                        |
| ------------- | ----------------------------------- | ------------------------------------------------- |
| AllocationBar | `accounts-tab.ts` の構成比の帯      | 全口座で1本の帯。マイナスの口座は帯から外し凡例へ |
| BucketCard    | `accounts-tab.ts`                   | 横スクロールのカード。押すとログを絞り込む        |
| FlowRow       | なし                                | 出金口座→入金口座の組ごとの振替額(集計を足す)     |
| PayeeRow      | `counterparty.ts`                   | 相手先ごとの外部出金額(集計を足す)                |
| TimelineItem  | `log-row.ts`                        | 口座色のタイル付きの1行                           |
| BottomSheet   | `swipe-delete.ts` / `memo-field.ts` | モバイルで行を押すとメモ・削除をまとめて出す      |

集計が2つ増え、ページ構成も ホーム / ログ / 設定 に変わるため、移行の手間は最も大きい。

## 案C のブラッシュアップ

3案のうち案C で進める。部品をライブラリから借りた場合の見え方を5通り作り、キャンバスの2ページ目に並べた。
サイズは esbuild で minify したバンドルを gzip して測った値(2026-12-20)。いまのダッシュボードは JS 29.8KB・CSS 7.1KB。

| 例                  | 主な部品                                                      | 増えるJS                   | 増えるCSS |
| ------------------- | ------------------------------------------------------------- | -------------------------- | --------- |
| C-1 定番(React)     | shadcn/ui(Radix)・Tremor(Recharts)・cmdk・Vaul・Sonner        | +257KB(Preact なら +196KB) | なし      |
| C-2 動き(React)     | Nivo Sankey・Nivo Pie・Motion・NumberFlow                     | +217KB                     | なし      |
| C-3 かわいく(React) | HeroUI v3(React Aria)・Embla・Vaul・Recharts RadialBar        | +262KB                     | なし      |
| C-4 daisyUI         | daisyUI 5(Tailwind プラグイン)のクラス                        | 0                          | +11KB     |
| C-5 Open Props      | Open Props のトークンと popover・dialog・details・scroll-snap | 0                          | +1〜4KB   |

React を入れる3例は、描画の約40モジュールと DOM テスト(約2,900行)を書き直すことになる。
React 単体で +67.6KB、Recharts だけで +111KB あり、配布サイズを増やさない方針とぶつかる。

C-4 を土台にして、C-5 の標準要素を足すのがよい。

- JS は増やさず CSS +11KB だけで済む。描画モジュールと DOM テストの骨組みを残したまま、クラスを差し替えていける
- 開閉は `<dialog>`・`<details>`・scroll-snap に任せる。どれもいまの下限 Firefox 109 で動く
- popover(Firefox 125)と View Transitions(Firefox 144)は、下限を上げるときに足す
- React にしたくなったら Preact(+6.5KB)にして、グラフは自前の SVG のまま

## C-4 の仕上げ

C-4 を軸にする。書体・数字・字詰め・余白の決まりを足した版を、キャンバスの3ページ目に置いた。
どれも CSS で決まり、JS は増えない。

### 文字

- Webフォントは読まない。英数字のフォントを和文より前に並べ、数字と「,」を英数字側の形で出す
  - `-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic UI", Meiryo, sans-serif`
- 大きさは 36 / 28 / 20 / 16 / 14 / 13 / 12px、太さは 400・600・700 の3つだけ
  - 800 はヒラギノでは W8 になり、游ゴシック UI では Bold のままなので、OS で太り方が揃わない
- 金額は `tabular-nums` で桁をそろえ、マイナスは「−」(U+2212)。「円」は 0.5em で少し薄く添える
- 見出しだけ `font-feature-settings: "palt"` で詰める。本文は詰めず、行間 1.6
- 摘要の半角カナ(`ｸﾚｼﾞﾂﾄｶ-ﾄﾞ`)は、表示だけ全角にそろえる(NFKC と、カナに挟まれた「-」を「ー」に)。検索と突き合わせには銀行の文字列をそのまま使う

### 細部

- 余白は 4 の倍数。カードの中は 16px、カードの間は 12px
- 角丸は入力・ボタン 8px、カード 16px、バッジは丸の3段
- 1px の枠(`#e8ebf0`)だけで、影は付けない。浮いて見せるのはトーストだけ
- 入力・ボタン・タブバーは高さ 44px
- アイコンは Lucide を写して同梱し、必ず文字を添える。ホームのために `house` を足す
- 口座カードは構成比と12月の増減を2行に分け、狭い幅でも途中で折り返さない

### daisyUI のテーマ

テーマの名前を `light` / `dark` にすると、いまの html の `data-theme` の切り替えと「属性なし=システムに従う」がそのまま使える。
使う部品を `include` で絞ると、CSS は +6.4KB で済む(全部品だと +11.6KB。gzip、Tailwind 4 + daisyUI 5.8.3 で実測。いまは 7.2KB)。
次の定義でビルドが通ることを確かめた。

```css
@plugin "daisyui" {
  themes: false;
  include:
    tab, card, stat, timeline, modal, dock, badge, join, progress, radialprogress, toast, alert,
    input, button, list, carousel, kbd;
}
@plugin "daisyui/theme" {
  name: "light";
  default: true;
  color-scheme: light;
  --color-base-100: #ffffff;
  --color-base-200: #f6f7f9;
  --color-base-300: #e8ebf0;
  --color-base-content: #0f172a;
  --color-neutral: #0f1b2d;
  --color-neutral-content: #f3f6fa;
  --color-primary: #0f172a;
  --color-primary-content: #ffffff;
  --color-success: #2f8f5b;
  --color-success-content: #ffffff;
  --radius-selector: 0.5rem;
  --radius-field: 0.5rem;
  --radius-box: 1rem;
  --size-field: 0.275rem;
  --border: 1px;
  --depth: 0;
  --noise: 0;
}
@plugin "daisyui/theme" {
  name: "dark";
  prefersdark: true;
  color-scheme: dark;
  --color-base-100: #121821;
  --color-base-200: #0b1016;
  --color-base-300: #1e2733;
  --color-base-content: #e6ecf3;
  --color-neutral: #1a2330;
  --color-neutral-content: #e6ecf3;
  --color-primary: #e6ecf3;
  --color-primary-content: #0b1016;
  --color-success: #3fa66f;
  --color-success-content: #0b1016;
  --radius-selector: 0.5rem;
  --radius-field: 0.5rem;
  --radius-box: 1rem;
  --size-field: 0.275rem;
  --border: 1px;
  --depth: 0;
  --noise: 0;
}
```

## アイコン候補

いまの `src/icon.svg` は16px(ツールバー)で雲の顔・¥・矢印が潰れる。
3案とも図形を2〜3個に減らし、グラデーションをやめて単色の地にした。

| ファイル                    | 名前         | 形                                                  |
| --------------------------- | ------------ | --------------------------------------------------- |
| `icons/icon-1-transfer.svg` | 二段振替     | 口座を表す白い帯2本と、上から下へ移す矢印           |
| `icons/icon-2-ring.svg`     | わけるリング | 3色に分かれた輪と¥。輪の色は口座色の暗所用から取る  |
| `icons/icon-3-cloud.svg`    | 雲の振替     | いまの雲を残し、顔とコインを雲の中の ⇄ に置き換える |

もう少し親しみのある形として、顔とほっぺを付けた3案も足した。
16pxでは顔が消えても、雲・がま口・ぶたの形だけで見分けられるようにしてある。

| ファイル                       | 名前         | 形                                                      |
| ------------------------------ | ------------ | ------------------------------------------------------- |
| `icons/icon-4-cloud-face.svg`  | ふわ雲       | いまの雲を主役にして笑顔とほっぺを足す。¥コインは小さく |
| `icons/icon-5-clasp-purse.svg` | がま口       | お財布をがま口にして顔を付ける。口金の玉が目印          |
| `icons/icon-6-piggy.svg`       | こぶた貯金箱 | 背中の口へ¥コインが入るところ。「分けて貯める」を表す   |

### がま口の画風

かわいい候補のうち、がま口を作り込む。口金を肩まで回して蝶番を付け、2つの玉を寄せた形に整え、同じ座標で8つの画風に描き分けた(キャンバスの4ページ目)。

| ファイル                         | 画風       | 形                                                    |
| -------------------------------- | ---------- | ----------------------------------------------------- |
| `icons/gamaguchi/g1-flat.svg`    | フラット   | 整えた基本形。面を平らに塗り、影は底の一段だけ        |
| `icons/gamaguchi/g2-line.svg`    | 線画       | 太さをそろえた線と淡い塗り。Lucide のアイコンと並ぶ   |
| `icons/gamaguchi/g3-puffy.svg`   | ぷっくり   | グラデーションとつやで立体に                          |
| `icons/gamaguchi/g4-pixel.svg`   | ドット絵   | 16×16 のマスに合わせた。16px でにじまない             |
| `icons/gamaguchi/g5-wagara.svg`  | 和柄       | 藍の青海波に金の口金、朱の地。顔は描かない            |
| `icons/gamaguchi/g6-sticker.svg` | ステッカー | 白いふちと濃い輪郭のシール。地は透明                  |
| `icons/gamaguchi/g7-hand.svg`    | 手描き     | 紙の地に水彩の塗りと、ゆらいだ線                      |
| `icons/gamaguchi/g8-minimal.svg` | ミニマル   | 地なし・1色。暗いツールバー用は `g8-minimal-dark.svg` |

ミニマルに決め、`src/icon.svg` を差し替えた。
暗いツールバーでは、明るい青の `src/icon-light.svg` に `action.theme_icons` で替わる(Firefox 109 から。いまの下限と同じ)。
`theme_icons` の `dark` / `light` はツールバーの色ではなく、テーマの文字(とアイコン)の色を指す。明るいツールバーには `dark` の青、暗いツールバーには `light` の明るい青が出る。
アドオン一覧(`icons`)は `theme_icons` を持たないため、どのテーマでも青のまま出る。
