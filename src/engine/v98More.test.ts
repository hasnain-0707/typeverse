import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WORLD_PALETTES } from '../themes/backgrounds';
import { shouldRunPreloader } from './preloader';
import { parseSlugPath, slugPathForState, withPosterSlug } from './slugs';
import { STYLE_ORDER } from './styleModes';
import { TYPEFACE_ORDER } from './typefaces';
import { decodeSharedState, encodeSharedState } from './urlState';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const BASE = 'https://typeverse-hazel.vercel.app';

describe('v98 slugs', () => {
  it('opens Pink exact old query link and rewrites it to slugs', () => {
    const old = `${BASE}/?style=crayon&bm=minimal&p=butter`
      + '&t=ABDUL+RASHEED+TALAL&seed=2766495091&f=cormorant';
    const decoded = decodeSharedState(old);
    expect(decoded.world ?? 'bloom').toBe('bloom');
    expect(decoded.background).toBe('butter');
    expect(decoded.style).toBe('crayon');
    expect(decoded.backgroundMode).toBe('minimal');
    expect(decoded.typeface).toBe('cormorant');
    expect(decoded.text).toBe('ABDUL RASHEED TALAL');
    expect(decoded.seed).toBe(2766495091);
    const rewritten = encodeSharedState(
      {
        text: decoded.text ?? '', seed: decoded.seed ?? 0,
        background: decoded.background ?? 'butter',
        backgroundMode: decoded.backgroundMode,
        style: decoded.style, styleParams: decoded.styleParams,
        typeface: decoded.typeface, world: 'bloom',
      },
      old,
    );
    expect(rewritten).toBe(
      `${BASE}/bloom/butter/crayon/minimal/cormorant`
      + '?t=ABDUL+RASHEED+TALAL&seed=2766495091',
    );
    expect(decodeSharedState(rewritten)).toMatchObject({
      background: 'butter', style: 'crayon',
      backgroundMode: 'minimal', typeface: 'cormorant',
      text: 'ABDUL RASHEED TALAL', seed: 2766495091,
    });
  });

  it('keeps defaults short and round-trips sampled combos', () => {
    expect(slugPathForState({})).toBe('/');
    expect(slugPathForState({ world: 'cosmic' })).toBe('/cosmic');
    expect(slugPathForState({ mode: 'poster' })).toBe('/poster');
    expect(slugPathForState({ mode: 'poster', posterPreset: 'gust' }))
      .toBe('/poster/gust');
    for (const world of ['bloom', 'cosmic'] as const) {
      for (const background of WORLD_PALETTES[world]) {
        for (const style of STYLE_ORDER) {
          for (const typeface of TYPEFACE_ORDER) {
            const url = encodeSharedState(
              {
                text: 'typeverse', seed: 7, world, background,
                backgroundMode: 'minimal', style,
                styleParams: { spx: 12.5, crw: 0.03 }, typeface,
              },
              `${BASE}/`,
            );
            const decoded = decodeSharedState(url);
            expect(decoded.world ?? 'bloom', url).toBe(world);
            expect(decoded.background, url).toBe(background);
            expect(decoded.style, url).toBe(style);
            expect(decoded.backgroundMode, url).toBe('minimal');
            expect(decoded.typeface ?? 'playfair', url).toBe(typeface);
            const parsed = new URL(url);
            for (const key of ['w', 'p', 'style', 'bm', 'f', 'mode', 'motion']) {
              expect(parsed.searchParams.has(key), url).toBe(false);
            }
          }
        }
      }
    }
  });

  it('poster slugs round-trip and layer URLs stay slug-clean', () => {
    const url = encodeSharedState(
      {
        text: 'bloom', seed: 3, background: 'void-nebula',
        world: 'cosmic', mode: 'poster', posterPreset: 'visitor',
      },
      `${BASE}/?mode=poster&motion=gust`,
    );
    expect(new URL(url).pathname).toBe('/cosmic/void-nebula/poster/visitor');
    expect(decodeSharedState(url).mode).toBe('poster');
    expect(decodeSharedState(url).posterPreset).toBe('visitor');
    expect(withPosterSlug(`${BASE}/bloom/butter?t=hi`, true, 'gust'))
      .toBe(`${BASE}/bloom/butter/poster/gust?t=hi`);
    expect(withPosterSlug(`${BASE}/bloom/butter/poster/gust?t=hi`, false))
      .toBe(`${BASE}/bloom/butter?t=hi`);
    expect(shouldRunPreloader('/poster', false)).toBe(false);
    expect(shouldRunPreloader('/bloom/butter', false)).toBe(true);
  });

  it('old query and retired links still open, invalid slugs fall back', () => {
    expect(decodeSharedState('?w=ember&p=ember-night&t=hi&seed=1'))
      .toMatchObject({ world: 'cosmic', background: 'void-nebula', retiredWorld: true });
    expect(decodeSharedState('/ember/ember-night/thread?t=hi'))
      .toMatchObject({
        world: 'cosmic', background: 'void-nebula',
        style: 'original', retiredWorld: true, retiredStyle: true,
      });
    expect(decodeSharedState('/neon-rain?t=hi').world).toBe('cosmic');
    expect(decodeSharedState('/ocean/ink?t=hi').style).toBe('original');
    const invalid = decodeSharedState('/bloom/banana?t=hi&seed=2');
    expect(invalid.slugInvalid).toBe(true);
    expect(invalid.text).toBe('hi');
    expect(parseSlugPath('/cosmic/lagoon/crayon').invalid).toBeUndefined();
  });

  it('vercel rewrites serve slugs, files stay files, unknown stays 404', () => {
    const config = JSON.parse(read('../../vercel.json'));
    const sources = config.rewrites.map((r: { source: string }) => r.source);
    expect(sources.join(' ')).toContain('bloom|cosmic');
    expect(sources.join(' ')).toContain('/poster');
    for (const rewrite of config.rewrites) {
      expect(rewrite.destination).toBe('/index.html');
      expect(rewrite.source).not.toContain('assets');
      expect(rewrite.source).not.toContain('fonts');
    }
    expect(read('../../vite.config.ts')).toContain("base: '/'");
    expect(read('../../public/404.html')).toContain('href="/bloom"');
  });

  it('heavy SEO: hazel naming, JSON-LD, sitemap slugs, manifest', () => {
    const html = read('../../index.html');
    expect(html).toContain('<title>Typeverse Hazel');
    expect(html).toContain('Typeverse Hazel, hazel typeverse');
    expect(html).toContain('rel="canonical" href="https://typeverse-hazel.vercel.app/"');
    expect(html).toContain('hreflang="en"');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('"@type": "WebApplication"');
    expect(html).toContain('"@type": "WebSite"');
    expect(html).toContain('"name": "Hasnain"');
    expect(html).not.toContain('abdulsaboor.is-a.dev');
    expect(html).toContain('<h1>Typeverse Hazel');
    expect(html).toContain('href="/bloom/butter"');
    expect(html).toContain('href="/poster"');
    const sitemap = read('../../public/sitemap.xml');
    for (const path of ['/', '/bloom', '/cosmic', '/poster',
      '/bloom/butter', '/cosmic/void-nebula', '/bloom/crayon',
      '/cosmic/cross-stitch']) {
      expect(sitemap).toContain(`<loc>${BASE}${path}</loc>`);
    }
    expect(read('../../public/robots.txt')).toContain('Allow: /');
    const manifest = JSON.parse(read('../../public/manifest.webmanifest'));
    expect(manifest.description).toContain('Typeverse Hazel');
    expect(manifest.shortcuts.map((s: { url: string }) => s.url))
      .toEqual(['/bloom', '/cosmic', '/poster']);
    expect(read('../../README.md')).toContain(
      'https://typeverse-hazel.vercel.app/bloom/butter/crayon/minimal/cormorant',
    );
    expect(read('../../public/sw.js')).toContain("const CACHE = 'typeverse-v101'");
  });
});
