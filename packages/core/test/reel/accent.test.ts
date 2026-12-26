/** The one surprise of a fast reel (reel/accent.ts), and that it stays away from what is not good for it. */
import { describe, expect, it } from "vitest";
import * as core from "../../src/index.ts";
import type { Asset, MediaClip, Project } from "../../src/index.ts";
import { madeUp, makeReel, SONGS } from "./matrix.ts";

const SEC = 1_000_000;
type Look =
  "dog" | "dog without a shape" | "dog in the dark" | "faces" | "lake" | "cake";

const as = (a: Asset, look: Look, i: number): Asset => {
  const { subject: _, ...read } = a.read!;
  const box = { x: 0.3, y: 0.35, w: 0.35, h: 0.5 };
  const base = { ...a, width: 4032, height: 3024 };
  const plain = {
    ...read,
    brightness: 0.55,
    light: "day" as const,
    quality: 0.7,
  };
  if (look === "lake" || look === "cake")
    return {
      ...base,
      subject: undefined,
      read: {
        ...plain,
        subjects: [look],
        shot: look === "lake" ? "wide" : "close",
        horizon: 0.4 + (i % 3) * 0.04,
      },
    };
  const dark = look === "dog in the dark";
  return {
    ...base,
    subject: {
      ...box,
      fx: 0.45,
      fy: 0.4,
      source: look === "faces" ? "face" : "saliency",
      faces: look === "faces" ? 2 : 0,
      confidence: 0.9,
      labels: [look === "faces" ? "2 people" : "dog"],
    },
    ...(look === "dog without a shape" || look === "faces"
      ? {}
      : {
          matte: {
            status: "ready",
            width: 1024,
            height: 768,
            fps: 1,
            version: 1,
          } as Asset["matte"],
        }),
    read: {
      ...plain,
      subjects: [look === "faces" ? "people" : "dog"],
      shot: "close",
      subject: box,
      ...(dark ? { brightness: 0.15, light: "night" as const } : {}),
    },
  };
};

const reel = (looks: readonly Look[], seed = 1): Project => {
  const pool = madeUp(core)
    .filter((s) => s.asset.kind === "image")
    .map((s, i) => ({ ...s, asset: as(s.asset, looks[i % looks.length]!, i) }));
  const { project, assets } = makeReel(core, pool, {
    seconds: 10,
    items: 12,
    kind: "landscape",
    song: SONGS[2]!,
    seed,
    idea: "closer",
  });
  expect(core.validateProject(project, assets)).toEqual([]);
  return project;
};

const standing = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) =>
    t.clips.filter(
      (c): c is MediaClip =>
        c.type === "image" && !!c.name?.endsWith("Stands in"),
    ),
  );

describe("Whoever the last picture is of", () => {
  it("stays standing in front of the next one, once in a reel and for a moment", () => {
    let some = 0;
    for (const seed of [1, 2, 3, 4]) {
      const p = reel(["dog", "lake"], seed);
      const [one, ...more] = standing(p);
      expect(more).toEqual([]);
      if (!one) continue;
      some++;
      expect(one.background?.mode).toBe("remove");
      expect(one.duration).toBeLessThan(1.3 * SEC);
      const cut = core.mainTrackLayout(p).find((e) => e.start === one.start);
      expect(cut).toBeDefined();
      expect((cut!.clip as MediaClip).assetId).not.toBe(one.assetId);
      // Over everything else, and gone from the canvas at the end.
      expect(core.evaluate(one.transform.y, one.duration)).toBeGreaterThan(
        1920,
      );
    }
    expect(some).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ["without a shape of its own", ["dog without a shape", "lake"]],
    ["in the dark", ["dog in the dark", "lake"]],
    ["before a cake", ["dog", "cake"]],
    ["before another dog", ["dog"]],
  ] satisfies [string, Look[]][])("does not do so %s", (_, looks) => {
    for (const seed of [1, 2, 3])
      expect(standing(reel(looks, seed))).toEqual([]);
  });
});

describe("Two pictures that match", () => {
  /** Where a point of the last picture and one of the next are on the canvas at a cut. */
  const jump = (p: Project): number[] => {
    const main = core.mainTrackLayout(p);
    const at = (id: string, t: number): number | undefined => {
      const c = p.tracks
        .flatMap((x) => (x.kind === "overlay" ? x.clips : []))
        .filter(
          (x): x is MediaClip =>
            x.type === "image" &&
            x.assetId === id &&
            x.start <= t &&
            x.start + x.duration > t,
        )
        .at(-1);
      if (!c || Object.values(c.crop).some((x) => x > 0.004)) return undefined;
      // The middle of the faces: 0.475 across a picture that is 2560 wide where it fills.
      return (
        core.evaluate(c.transform.x, t - c.start) -
        0.025 * 2560 * core.evaluate(c.transform.scale, t - c.start)
      );
    };
    return main.slice(1).flatMap((e, i) => {
      const a = at((main[i]!.clip as MediaClip).assetId, e.start - 2000);
      const b = at((e.clip as MediaClip).assetId, e.start + 2000);
      return a === undefined || b === undefined ? [] : [Math.abs(a - b)];
    });
  };

  it("meet with their faces in one place", () => {
    const best = [1, 2, 3, 4].map((seed) =>
      Math.min(...jump(reel(["faces"], seed))),
    );
    expect(best.filter((x) => x < 90).length).toBeGreaterThanOrEqual(2);
  });
});
