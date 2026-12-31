/**
 * 銀行サイトの上に重ねるパネルの見た目。
 *
 * ダッシュボードと同じ視覚言語(slate/skyのデザイントークン)。銀行サイトには
 * TailwindがなくCSSにも影響されたくないため、HEX値をすべてインラインで当てる
 */
const PANEL_PALETTES = {
  light: {
    surface: "#fff",
    border: "#e2e8f0", // slate-200
    text: "#0f172a", // slate-900
    subtle: "#64748b", // slate-500
    inputBorder: "#cbd5e1", // slate-300
    accent: "#0284c7", // sky-600
    accentText: "#fff",
    focusRing: "#0ea5e9", // sky-500
    danger: "#be123c", // rose-700
    // 口座の色。ダッシュボード(dashboard/dom.ts)と同じ並び。ずれるとテストが落ちる
    accounts: ["#0072B2", "#D55E00", "#009E73", "#AA5A87", "#5B5EA6", "#8C6D1F"],
  },
  dark: {
    surface: "#020617", // slate-950
    border: "#1e293b", // slate-800
    text: "#f1f5f9", // slate-100
    subtle: "#94a3b8", // slate-400
    inputBorder: "#475569", // slate-600
    accent: "#38bdf8", // sky-400
    accentText: "#020617",
    focusRing: "#38bdf8",
    danger: "#fb7185", // rose-400
    accounts: ["#56B4E9", "#E69F00", "#3FC7A1", "#CC79A7", "#9A9CE0", "#D9C55A"],
  },
};

export type PanelPalette = typeof PANEL_PALETTES.light;

/**
 * 明暗を固定している人にはその通りに描く。「システムに合わせる」(既定)と
 * 未設定・知らない値のときだけOSの設定を見る
 */
export function resolvePalette(doc: Document, theme: string | null): PanelPalette {
  if (theme === "light" || theme === "dark") {
    return PANEL_PALETTES[theme];
  }
  const dark = doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
  return dark ? PANEL_PALETTES.dark : PANEL_PALETTES.light;
}

export function buildPanel(doc: Document, id: string, palette: PanelPalette): HTMLDivElement {
  const panel = doc.createElement("div");
  panel.id = id;
  panel.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;flex-direction:column;gap:10px;" +
    `width:min(360px,calc(100vw - 32px));box-sizing:border-box;background:${palette.surface};color:${palette.text};` +
    `border:1px solid ${palette.border};border-radius:14px;padding:12px 14px;` +
    "box-shadow:0 4px 24px rgba(15,23,42,.18);font:14px -apple-system,BlinkMacSystemFont,'Segoe UI','Hiragino Sans','Noto Sans JP',system-ui,sans-serif;";
  return panel;
}

/**
 * 書き込みが終わるまで、「閉じる」以外のボタンを押せなくする。
 * 途中で別の操作を始めると、片方だけが済んだ記録が残る
 */
export async function holdButtons(panel: HTMLElement, write: () => Promise<void>): Promise<void> {
  const buttons = [...panel.querySelectorAll<HTMLButtonElement>("button:not(.close)")];
  const setDisabled = (disabled: boolean): void => {
    for (const button of buttons) {
      button.disabled = disabled;
    }
  };
  setDisabled(true);
  try {
    await write();
  } finally {
    setDisabled(false);
  }
}

/** パネルの主な操作のボタン */
export function buildPrimaryButton(
  doc: Document,
  label: string,
  palette: PanelPalette,
): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.style.cssText =
    `font:inherit;font-weight:600;background:${palette.accent};color:${palette.accentText};` +
    "border:none;border-radius:8px;padding:8px 16px;min-height:40px;cursor:pointer;flex-shrink:0;";
  return button;
}
