import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('v96 credit heading', () => {
  it('shows the project credit without linking to a previous author profile', () => {
    const app = read('../App.tsx');
    expect(app).toContain('project-credit');
    expect(app).toContain('a project by');
    expect(app).toContain('project-credit-name">Hasnain</span>');
    expect(app).not.toContain('abdulsaboor.is-a.dev');
    expect(app).not.toContain('Abdul Saboor');
    expect(app).not.toContain('typeverse by devjunex');
  });

  it('rides the chrome pop, so the preloader stage stays blank', () => {
    const app = read('../App.tsx');
    const chrome = app.indexOf('{chromeVisible && (');
    const credit = app.indexOf('project-credit');
    expect(chrome).toBeGreaterThan(-1);
    expect(credit).toBeGreaterThan(chrome);
    expect(app).toContain('project-credit${chromeClass}');
  });

  it('stays out of Poster and Export artwork', () => {
    expect(read('../components/Poster.tsx')).not.toContain('project-credit');
    expect(read('../components/ExportPanel.tsx')).not.toContain('project-credit');
    expect(read('../components/Poster.tsx')).not.toContain('abdulsaboor.is-a.dev');
  });

  it('is one slim row above chrome at every width, 44px link target', () => {
    const css = read('../styles.css');
    const v96 = css.slice(css.indexOf('v96 credit heading'));
    expect(v96).toContain('flex: 1 0 100%;');
    expect(v96).toContain('"credit credit"');
    expect(v96).toContain('.project-credit-name');
    expect(v96).toContain('.app[data-keyboard-open="true"] .project-credit { display: none; }');
  });

  it('wrapped lines reserve room for the credit row', () => {
    const app = read('../App.tsx');
    expect(app).toContain('Credit heading row plus the chrome rows');
    expect(app).toContain('Math.min(220, Math.max(114, viewBox.height * 0.28 + 30))');
  });

  it('credits Hasnain in README and metadata, preserves the worker version', () => {
    expect(read('../../README.md')).toContain('a project by Hasnain');
    expect(read('../../index.html')).toContain('content="Hasnain"');
    expect(read('../../index.html')).not.toContain('Abdul Saboor');
    expect(read('../../public/sw.js')).toContain("const CACHE = 'typeverse-v101';");
  });
});
