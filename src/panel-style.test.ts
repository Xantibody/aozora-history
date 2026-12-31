import { describe, expect, it } from "vitest";
import { accountColorAt } from "./dashboard/dom.ts";
import { resolvePalette } from "./panel-style.ts";

// 明暗を指定して呼ぶと documentは見ない
const paletteFor = (theme: "light" | "dark"): ReturnType<typeof resolvePalette> =>
  resolvePalette({} as Document, theme);

describe("銀行サイトに重ねるパネルの口座色", () => {
  it("ダッシュボードの口座色と、順番も明暗も同じ", () => {
    const [light, dark] = [paletteFor("light").accounts, paletteFor("dark").accounts];

    expect(light.map((color, index) => `bg-[${color}] dark:bg-[${dark[index]}]`)).toStrictEqual(
      light.map((_color, index) => accountColorAt(index).dot),
    );
    // 何色で一巡するかも揃える
    expect(accountColorAt(light.length)).toBe(accountColorAt(0));
    expect(dark).toHaveLength(light.length);
  });
});
