import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GhostLayer, SceneFit, StageViewBox } from './components/BloomScene';
import type { CosmicGhostLayer } from './components/CosmicScene';
import {
  STYLE_GLYPHS, STYLE_LABELS, STYLE_ORDER, clampStyleParams,
  sliderForStyle, sliderInputValue, sliderParamValue,
  type StyleMode, type StyleParams,
} from './engine/styleModes';
import {
  butterflyVisitorActive, duoPoses, initialButterflyDuo, makeFallingRose, makePopDrops,
  stepButterflyDuo, stepFallingRoses, stepPopDrops, summonButterflyVisitor,
  type ButterflyBounds, type ButterflyDuoState, type ButterflyPose,
  type FallingKind, type FallingRose, type PopDrop,
} from './engine/life';
import { BASELINE_FRACTION, BIRTH_TIMING, condenseWidths, generateBloomScene, layoutText, desktopWrapLineWidth, mobileGardenFit, mobileWrapLineWidth, removedGrowthIds, seedForNewWord, STAGE_HEIGHT, STAGE_WIDTH, typeFit, type AmbientPhase, type BloomScene as Scene, type Point, type TypeFit } from './engine/scene';
import {
  INTRO_TIMING,
  PRELOADER_WORD,
  preloaderDuration,
  preloaderFrame,
  shouldRunPreloader,
  type PreloaderPhase,
} from './engine/preloader';
import { decodeSessionDraft, decodeSharedState, encodeSessionDraft, encodeSharedState, MAX_TEXT_LENGTH, normaliseTextInput, removeLastCodePoint, sanitiseText, SESSION_DRAFT_KEY, type SharedState } from './engine/urlState';
import {
  altShortcutKey, deleteLastWord, editKind, isAltGrPrintable, isComposingEvent, livePrunedIds, shouldCoalesceEdit, shouldCoalesceLook, shouldHoldCompositionDraft,
  type LookBurst, type LookKind,
  stripLeadingSpaces, type EditBurst,
} from './engine/typing';
import { cosmicGrowthIds, generateCosmicScene, type CosmicScene as CosmicSceneModel } from './engine/cosmic';
import { guardWorldId, hintForWorldStyle, shortHintForWorld, type WorldId } from './engine/world';
import { parseSlugPath, withPosterSlug } from './engine/slugs';
import { prunePointInBounds, pruneTolerancePx, tapSlopPx, viewportFit } from './engine/viewport';
import { clearGlyphCache, measureGlyphs, setTypefaceReady } from './engine/glyphs';
import { TYPEFACE_ORDER, TYPEFACES, type TypefaceId } from './engine/typefaces';
import {
  BACKGROUND_MODE_LABELS, BACKGROUNDS, WORLD_PALETTES,
  backgroundForWorldSwitch, isLightColour,
  type BackgroundId, type BackgroundMode,
} from './themes/backgrounds';
import { undoActionState, wordsActionState } from './engine/panel';
import {
  QUALITY_PROFILES, browserQualitySignals, initialQualityTier,
  qualityDowngradeDecision, type QualityTier,
} from './engine/quality';
import {
  BLOOM_MOTION, COSMIC_MOTION, motionDuration,
} from './engine/authoredMotion';
import { graphemeLength, graphemeUnits } from './engine/textUnits';
import type { PosterPresetId } from './engine/poster';
import {
  initialOverlay, overlayLayers, reconcileOverlayStack,
  type OverlayEntry, type OverlayLayer,
} from './engine/navigation';
import {
  clickBurstLimit, clickDropCount, nearestBloomTap, nearestCosmicTap,
  isVisitorWord, visitorSummonReady, type ClickBurst,
} from './engine/clickMotion';

declare global {
  interface Window {
    /** Exact current setup, refreshed by App so a chunk-recovery
     * reload can carry unshared words into the new build. */
    __typeverseRecoveryUrl?: string;
    __typeverseFlushRecovery?: () => string;
    __typeverseChunkCancelledAt?: number;
  }
}

// Code splitting: the first paint only needs the active world.
// Poster, Export and the inactive world load on intent, or on
// idle when the device and connection can afford prefetching.
// A deploy can retire the hashed chunk an open tab is about to
// request. One reload lands on the new build; a second failure
// is real and reaches the error boundary.
function loadChunk<T>(load: () => Promise<T>, quiet = false): Promise<T> {
  const startedAt = Date.now();
  const cancelled = () => (window.__typeverseChunkCancelledAt ?? 0) > startedAt;
  return load().then((loaded) => {
    if (cancelled()) return loaded;
    // A quiet prefetch success must not clear the recovery guard:
    // another chunk may still be the retired one.
    if (!quiet) {
      try { window.sessionStorage.removeItem('typeverse-chunk-reload'); } catch { /* ignore */ }
    }
    return loaded;
  }).catch((error: unknown) => {
    // Prefetch and hover loads are optional. Their failure must
    // never reload the page or discard unshared words; only a
    // chunk the user actually opened may recover by reloading.
    if (quiet || cancelled() || !navigator.onLine) throw error;
    const key = 'typeverse-chunk-reload';
    try {
      if (!window.sessionStorage.getItem(key)) {
        window.sessionStorage.setItem(key, '1');
        // Carry the exact words, world, style and Poster mode
        // into the reload. The address bar alone may lag behind
        // unshared typing, and losing a word to a deploy is the
        // one recovery failure the typer would actually feel.
        const recoveryUrl = window.__typeverseFlushRecovery?.()
          ?? window.__typeverseRecoveryUrl;
        if (recoveryUrl) {
          try {
            window.history.replaceState(
              window.history.state, '', recoveryUrl,
            );
          } catch { /* reload still lands on the new build */ }
        }
        window.location.reload();
        return new Promise<T>(() => {});
      }
    } catch { /* storage blocked: fall through to the boundary */ }
    throw error;
  });
}
const loadBloomScene = (quiet = false) => loadChunk(() => import('./components/BloomScene'), quiet);

/** Typefaces beyond Playfair load lazily: the @font-face is
 * only registered on selection, hover or focus of its bar
 * button, so a plain visit downloads no extra font bytes.
 * Latin and latin-ext subsets, font-display swap. */
const LATIN_RANGE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const EXT_RANGE = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+20B9,U+2113,U+2C60-2C7F,U+A720-A7FF';
const registeredFaces = new Set<TypefaceId>(['playfair']);
function registerTypeface(id: TypefaceId): void {
  if (registeredFaces.has(id) || typeof FontFace === 'undefined') return;
  registeredFaces.add(id);
  const face = TYPEFACES[id];
  for (const [file, range] of [[face.latinFile, LATIN_RANGE], [face.extFile, EXT_RANGE]] as const) {
    const fontFace = new FontFace(face.family, `url(${file}) format('woff2')`, {
      weight: String(face.weight), style: 'normal', display: 'swap', unicodeRange: range,
    });
    document.fonts.add(fontFace);
    void fontFace.load().catch(() => {});
  }
}
const loadCosmicScene = (quiet = false) => loadChunk(() => import('./components/CosmicScene'), quiet);
const loadPoster = (quiet = false) => loadChunk(() => import('./components/Poster'), quiet);
const loadExportPanel = (quiet = false) => loadChunk(() => import('./components/ExportPanel'), quiet);
const BloomScene = lazy(() => loadBloomScene().then((m) => ({ default: m.BloomScene })));
const CosmicScene = lazy(() => loadCosmicScene().then((m) => ({ default: m.CosmicScene })));
const Poster = lazy(() => loadPoster().then((m) => ({ default: m.Poster })));
const ExportPanel = lazy(() => loadExportPanel().then((m) => ({ default: m.ExportPanel })));

/** Local chunk boundary: a failed Poster or Export load must
 * not replace the whole stage. Retry recreates the lazy
 * component, because a rejected lazy promise stays cached. */
class ChunkBoundary extends Component<{
  children: ReactNode;
  fallback: ReactNode;
  resetKey: number;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(previous: { resetKey: number }) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// Start the active world chunk beside the App chunk instead of
// after first render, so splitting never delays the preloader.
if (typeof window !== 'undefined') {
  // Preload the world that will actually open: a shared link,
  // a same-tab draft, or a retired-world link landing in
  // Cosmic. Keying off the raw w parameter blank-staged those.
  const shared = decodeSharedState(locationPathSearch());
  const draft = shared.text?.trim() || shared.mode === 'poster'
    ? null : sessionDraft();
  const world = shared.world ?? draft?.world ?? 'bloom';
  void (world === 'cosmic' ? loadCosmicScene(true) : loadBloomScene(true)).catch(() => {});
  if (shared.mode === 'poster') void loadPoster(true).catch(() => {});
}

interface Snapshot {
  text: string;
  seed: number;
  background: BackgroundId;
  /** False until the user or a shared link chooses a palette.
   * Cosmic may then use Void Nebula without overriding a choice. */
  backgroundChosen: boolean;
  /** Minimal flat palette or Themed signature motifs. Part of
   * the snapshot, so undo, share links and reload all keep it. */
  backgroundMode: BackgroundMode;
  prunedIds: string[];
  world: WorldId;
  /** Style is part of the look undo restores, not a side state
   * that survives an undo of the words beneath it. */
  styleMode: StyleMode;
  styleParams: StyleParams;
  /** Poster motion preset rides the snapshot too: Undo after a
   * preset change used to revert the words instead. */
  posterPreset: PosterPresetId;
  /** Typeface rides the snapshot: undo, share links (f=) and
   * the same-tab draft all keep the chosen face. */
  typeface: TypefaceId;
}

interface PreloaderState {
  letters: number;
  phase: PreloaderPhase;
  /** False while TYPEVERSE types on the blank stage, true from the
   * moment the word is complete and the whole screen pops up. */
  chromeVisible: boolean;
}

const DEFAULT_SEED = 20261216;

/** Every growth id a word can carry in either world, derived
 * from the id grammar. Switching world or style marks growth
 * still without generating the inactive world's scene. */
function allGrowthIds(text: string, seed: number): string[] {
  const ids: string[] = [];
  const units = graphemeUnits(text);
  const letters = units
    .map((char, index) => ({ char, index }))
    .filter(({ char }) => char !== ' ');
  letters.forEach(({ char, index }, ordinal) => {
    ids.push(`plant-${seed}-${index}-${char}`);
    ids.push(`cosmic-${seed}-${index}-${char}`);
    // Connectors exist only between letters. Phantom ids for
    // the last letter pre-marked the next append's connector
    // still, so it appeared instantly beside a growing plant.
    if (ordinal < letters.length - 1) {
      ids.push(`runner-${seed}-${index}`);
      ids.push(`constellation-${seed}-${index}`);
    }
  });
  // Tails sit at per-line visual extremes, which for RTL and
  // wrapped phrases are not the logical first/last letters.
  // Mark both sides of every letter; phantom ids intersect away.
  for (const letter of letters) {
    ids.push(`tail-${seed}-${letter.index}--1`, `tail-${seed}-${letter.index}-1`);
    ids.push(`comet-tail-${seed}-${letter.index}--1`, `comet-tail-${seed}-${letter.index}-1`);
  }
  return ids;
}

/** Edge tails exposed by a backspace. The removed tail retracts
 * in the ghost layer; the newly exposed live tail must not also
 * draw in over it, or two tails compete at the word edge. */
function exposedTailIds(text: string, seed: number): string[] {
  const units = graphemeUnits(text);
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (units[index] === ' ') continue;
    return [
      `tail-${seed}-${index}-1`, `tail-${seed}-${index}--1`,
      `comet-tail-${seed}-${index}-1`, `comet-tail-${seed}-${index}--1`,
    ];
  }
  return [];
}

/** Name what Undo or Redo actually restored. Look-only steps
 * used to announce restored words, which told screen-reader
 * users the wrong thing changed. */
function snapshotChangeLabel(previous: Snapshot, current: Snapshot, verb: 'Undone' | 'Redone'): string {
  if (previous.world !== current.world) return `${verb}. ${previous.world[0].toUpperCase()}${previous.world.slice(1)} world restored`;
  if (previous.background !== current.background || previous.backgroundChosen !== current.backgroundChosen) {
    return `${verb}. ${BACKGROUNDS[previous.background].label} palette restored`;
  }
  if (previous.backgroundMode !== current.backgroundMode) {
    return `${verb}. ${previous.backgroundMode === 'minimal' ? 'Minimal' : 'Themed'} background restored`;
  }
  if (previous.typeface !== current.typeface) return `${verb}. ${TYPEFACES[previous.typeface].label} typeface restored`;
  if (previous.posterPreset !== current.posterPreset) return `${verb}. Poster motion restored`;
  if (previous.styleMode !== current.styleMode) return `${verb}. ${STYLE_LABELS[previous.styleMode]} style restored`;
  if (JSON.stringify(previous.styleParams) !== JSON.stringify(current.styleParams)) return `${verb}. Style setting restored`;
  if (previous.text !== current.text) return previous.text.trim() ? `${verb}. Previous words restored` : `${verb}. Stage restored`;
  if (previous.seed !== current.seed) return `${verb}. Previous arrangement restored`;
  if (previous.prunedIds.join() !== current.prunedIds.join()) return `${verb}. Previous cuts restored`;
  return `${verb}. Stage restored`;
}

function stageViewBox(width: number, height: number): StageViewBox {
  // The viewBox is the viewport itself, so scene fitting works in real
  // pixels and the stage proportions match the reference exactly.
  return { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) };
}

/**
 * Reference proportions at 1920x959: cap height and lowercase
 * x-height both near 150px, phrase width near 1520px, baseline
 * 57.5 percent. Scale is case-aware (see typeFit); width
 * overflow condenses glyphs instead of shrinking type.
 */
function fitScene(scene: { contentWidth: number; lineCount: number; lineHeight: number }, viewBox: StageViewBox, fitInfo: TypeFit, cosmic = false, dockHeight = 104): SceneFit {
  // Desktop leaves room for the right runner tail. On narrow
  // stages that padding pushed the first letter off the left edge.
  const lineWidth = scene.contentWidth > 0
    ? scene.contentWidth + (viewBox.width < 700 ? 0 : 44)
    : 0;
  // Wrapped mobile lines form one centred block between the top
  // chrome and the hint, at natural glyph proportions.
  const mobile = viewBox.width < 700
    ? mobileGardenFit(
        scene.contentWidth, scene.lineCount, scene.lineHeight,
        viewBox.width, viewBox.height, fitInfo.scale,
        // Credit heading row plus the chrome rows and the
        // contextual slider row stay clear of wrapped lines.
        84,
        // Reserve follows the measured dock height, so font
        // scaling or a hidden typeface row can never leave
        // wrapped lines centred under the dock or the hint.
        Math.max(0, dockHeight - 70),
      )
    : null;
  const wrappedDesktop = !mobile && scene.lineCount > 1
    ? (() => {
        // Reserves scale with height: fixed 190/96 plus a 240px
        // floor clipped wrapped phrases in short landscape and
        // split-screen windows wider than the mobile breakpoint.
        const topReserve = Math.min(220, Math.max(114, viewBox.height * 0.28 + 30));
        const bottomReserve = Math.min(140, Math.max(84, viewBox.height * 0.18));
        const available = Math.max(120, viewBox.height - topReserve - bottomReserve);
        const topExtent = 285;
        const extent = topExtent + (scene.lineCount - 1) * scene.lineHeight + 220;
        const scale = Math.min(
          0.72,
          scene.contentWidth > 0
            ? (viewBox.width * 0.88) / (scene.contentWidth + 110)
            : fitInfo.scale,
          available / extent,
        );
        return {
          scale,
          baseline: topReserve
            + Math.max(0, (available - extent * scale) / 2)
            + topExtent * scale,
        };
      })()
    : null;
  const mobileScale = mobile
    ? mobile.scale * (cosmic && scene.lineCount <= 2 ? 1.02 : 1)
    : wrappedDesktop?.scale ?? fitInfo.scale;
  const baseline = mobile
    ? mobile.baseline
    : wrappedDesktop?.baseline
      ?? viewBox.height * BASELINE_FRACTION + (viewBox.width <= 760 ? 26 : 0);
  return {
    scale: mobileScale,
    tx: viewBox.width / 2 - mobileScale * (lineWidth / 2),
    ty: baseline,
    condense: fitInfo.condense,
    capSquash: fitInfo.capSquash,
  };
}

function distanceToSegment(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function distanceToPolyline(point: Point, points: Point[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    best = Math.min(best, distanceToSegment(point, points[i], points[i + 1]));
  }
  return best;
}

function sessionDraft(): Partial<SharedState> | null {
  try {
    return decodeSessionDraft(window.sessionStorage.getItem(SESSION_DRAFT_KEY));
  } catch { return null; }
}

/** Slug path plus query: the one address form decode reads,
 * so old query links and new slug links land identically. */
function locationPathSearch(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function initialState(): Snapshot {
  if (typeof window === 'undefined') {
    return { text: '', seed: DEFAULT_SEED, background: 'rose-noir', backgroundChosen: false, backgroundMode: 'themed', prunedIds: [], world: 'bloom', styleMode: 'original', styleParams: clampStyleParams({}), posterPreset: 'breathe', typeface: 'playfair' };
  }
  const shared = decodeSharedState(locationPathSearch());
  // A shared garden or Poster link always wins. Otherwise a
  // same-tab draft restores plain typing after reload, while
  // explicit world, palette or style parameters in the address
  // bar still override the draft look.
  const draft = shared.text?.trim() || shared.mode === 'poster'
    ? null : sessionDraft();
  const params = new URLSearchParams(window.location.search);
  const world = shared.world ?? draft?.world ?? 'bloom';
  const draftBackgroundChosen = draft?.background !== undefined
    && draft.backgroundChosen !== false;
  const backgroundChosen = shared.background !== undefined
    || draftBackgroundChosen;
  const hasStyleParams = parseSlugPath(window.location.pathname).hasStyleToken
    || ['style', 's', 'spx', 'crw'].some((key) => params.has(key));
  return {
    // An empty t= is no garden at all: it must not beat the draft.
    text: shared.text?.trim() ? shared.text : draft?.text ?? '',
    seed: shared.seed ?? draft?.seed ?? DEFAULT_SEED,
    background: shared.background
      ?? (draftBackgroundChosen ? draft.background : undefined)
      ?? backgroundForWorldSwitch('rose-noir', world, false),
    backgroundChosen,
    backgroundMode: shared.backgroundMode ?? draft?.backgroundMode ?? 'themed',
    prunedIds: (shared.text?.trim() ? shared.prunedIds : draft?.prunedIds) ?? [],
    world,
    styleMode: hasStyleParams ? shared.style ?? 'original' : draft?.style ?? shared.style ?? 'original',
    styleParams: hasStyleParams ? shared.styleParams ?? clampStyleParams({}) : draft?.styleParams ?? shared.styleParams ?? clampStyleParams({}),
    posterPreset: shared.posterPreset ?? 'breathe',
    typeface: shared.typeface ?? draft?.typeface ?? 'playfair',
  };
}

function initialMode(): 'type' | 'poster' {
  if (typeof window === 'undefined') return 'type';
  return decodeSharedState(locationPathSearch()).mode ?? 'type';
}

function initialPreloader(): PreloaderState | null {
  if (typeof window === 'undefined') return null;
  // Shared links go straight to the shared garden and reduced
  // motion lands on the stage. Everything else gets the intro
  // once per load, in the palette and style the link carries.
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!shouldRunPreloader(locationPathSearch(), reduced)) return null;
  if (sessionDraft()) return null;
  return { letters: 0, phase: 'typing', chromeVisible: false };
}

export default function App() {
  const [state, setState] = useState<Snapshot>(initialState);
  const [history, setHistory] = useState<Snapshot[]>([]);
  // Redo stack, keyboard only (Ctrl+Shift+Z / Ctrl+Y). No new
  // chrome: the undo button stays the one visible control.
  const [future, setFuture] = useState<Snapshot[]>([]);
  const editBurstRef = useRef<EditBurst | null>(null);
  const lookBurstRef = useRef<LookBurst | null>(null);
  const capAnnouncedAtRef = useRef(0);
  const [toast, setToast] = useState(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    const shared = decodeSharedState(locationPathSearch());
    if (shared.retiredWorld) {
      return 'That world retired. Your words opened in Cosmic';
    }
    if (shared.paletteMigrated && shared.background) {
      return `That palette retired. Your words opened in ${BACKGROUNDS[shared.background].label}`;
    }
    if (shared.retiredStyle) {
      return 'That style retired. Your words opened in Original';
    }
    if (shared.slugInvalid) {
      return 'Part of that link could not be read. Your words opened in the closest look';
    }
    try {
      if (window.sessionStorage.getItem('typeverse-chunk-reload')
        && (params.get('t') || shared.mode === 'poster')) {
        return 'Updated. Your words are still here';
      }
    } catch { /* storage blocked: no recovery note */ }
    if (!params.get('t')?.trim() && shared.mode !== 'poster'
      && sessionDraft()) {
      return 'Words restored from this tab';
    }
    return '';
  });
  const [toastNonce, setToastNonce] = useState(0);
  const [toastVisible, setToastVisible] = useState(true);
  // Growth restored by undo appears at final size instantly. Ids stay
  // in this set only while that growth is on stage, so deleting and
  // retyping the same letter pops again like a fresh keystroke.
  const [stillIds, setStillIds] = useState<ReadonlySet<string>>(new Set());
  // Removed growth lingering for the fast un-grow, about 150ms.
  const [ghosts, setGhosts] = useState<GhostLayer[]>([]);
  const [cosmicGhosts, setCosmicGhosts] = useState<CosmicGhostLayer[]>([]);
  const [gravityWell, setGravityWell] = useState<Point | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [qualityTier, setQualityTier] = useState<QualityTier>(() => initialQualityTier(
    browserQualitySignals(
      typeof window !== 'undefined'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    ),
  ));
  const quality = QUALITY_PROFILES[qualityTier];
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const [documentPaused, setDocumentPaused] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );
  const [preloader, setPreloader] = useState<PreloaderState | null>(initialPreloader);
  // Ambient idle bloom cycle. Any interaction resets the wait.
  const [ambientPhase, setAmbientPhase] = useState<AmbientPhase>('idle');
  const [ambientCycle, setAmbientCycle] = useState(0);
  const [perchIndex] = useState(0);
  const [interactionNonce, setInteractionNonce] = useState(0);
  const [chromePop, setChromePop] = useState(false);
  // Reload on a sentinel entry restores its overlay, so Back
  // closes a visible layer instead of landing on a dead press.
  const [restoredOverlay] = useState(() => initialOverlay(
    initialMode(),
    typeof window === 'undefined' ? null
      : window.history.state as {
        typeverseLayer?: string; typeverseIndex?: number; typeverseStack?: unknown;
      } | null,
  ));
  const [mode, setMode] = useState<'type' | 'poster'>(restoredOverlay.mode);
  const posterPreset = state.posterPreset;
  const styleMode = state.styleMode;
  const styleParams = state.styleParams;
  const setStyleParams = useCallback((
    next: StyleParams | ((current: StyleParams) => StyleParams),
  ) => {
    setState((current) => ({
      ...current,
      styleParams: typeof next === 'function' ? next(current.styleParams) : next,
    }));
  }, []);
  const [exportOpen, setExportOpen] = useState(restoredOverlay.exportOpen);
  const [exportOrigin, setExportOrigin] = useState<'type' | 'poster'>(restoredOverlay.exportOrigin);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareDone, setShareDone] = useState<'' | 'copied' | 'shared'>('');
  const shareDoneTimerRef = useRef(0);
  // Synchronous guard: state alone lets a held Alt+S repeat
  // double-fire the native sheet before React re-renders.
  const shareBusyRef = useRef(false);
  // Only local typing shortens the hint. Arriving on a shared
  // garden, then clearing it, still teaches tap/drag/keys once.
  const [hasTyped, setHasTyped] = useState(false);
  const [posterExporting, setPosterExporting] = useState(false);
  const [exportExporting, setExportExporting] = useState(false);
  const [posterAttempt, setPosterAttempt] = useState(0);
  const [exportAttempt, setExportAttempt] = useState(0);
  const [worldAttempt, setWorldAttempt] = useState(0);
  const PosterLazy = useMemo(() => posterAttempt === 0 ? Poster
    : lazy(() => loadPoster().then((m) => ({ default: m.Poster }))), [posterAttempt]);
  const ExportLazy = useMemo(() => exportAttempt === 0 ? ExportPanel
    : lazy(() => loadExportPanel().then((m) => ({ default: m.ExportPanel }))), [exportAttempt]);
  // Retry recreates the world lazy component, like Poster and
  // Export: a rejected lazy promise stays cached forever.
  const BloomLazy = useMemo(() => worldAttempt === 0 ? BloomScene
    : lazy(() => loadBloomScene().then((m) => ({ default: m.BloomScene }))), [worldAttempt]);
  const CosmicLazy = useMemo(() => worldAttempt === 0 ? CosmicScene
    : lazy(() => loadCosmicScene().then((m) => ({ default: m.CosmicScene }))), [worldAttempt]);
  // One full-quality choice for Export and Poster this session.
  const [fullQualityExport, setFullQualityExport] = useState(false);
  const [helpOpen, setHelpOpen] = useState(restoredOverlay.helpOpen);
  const [moreOpen, setMoreOpen] = useState(restoredOverlay.moreOpen);
  const [sliderDraft, setSliderDraft] = useState<number | null>(null);
  const pendingStyleRef = useRef<StyleParams | null>(null);
  const styleCommitTimerRef = useRef(0);
  const sliderGestureRef = useRef(false);
  const sliderGestureTimerRef = useRef(0);
  // Once a garden arrives by share link or is shared, the address
  // bar keeps t and seed current as it changes, so a reload
  // restores the garden on screen instead of the stale shared one.
  // Plain loads never gain t, so reload still runs the preloader.
  const [sharedSync, setSharedSync] = useState(() => {
    if (typeof window === 'undefined') return false;
    const shared = decodeSharedState(locationPathSearch());
    // Poster is a studio: its words persist across reload even
    // when the visit did not start from a shared garden link.
    return shared.mode === 'poster'
      || Boolean(shared.text?.trim());
  });
  const [butterflyPoses, setButterflyPoses] = useState<ButterflyPose[]>([]);
  const [fallingRoses, setFallingRoses] = useState<FallingRose[]>([]);
  const [popDrops, setPopDrops] = useState<PopDrop[]>([]);
  const [clickBursts, setClickBursts] = useState<ClickBurst[]>([]);
  const [tappedPlant, setTappedPlant] = useState<{ id: string; nonce: number } | null>(null);
  const [tappedSystem, setTappedSystem] = useState<{ id: string; nonce: number } | null>(null);
  const [cometSummoned, setCometSummoned] = useState(false);
  const [cometKey, setCometKey] = useState(0);
  const [caretDim, setCaretDim] = useState(false);
  // IME draft held in the hidden input until composition ends.
  // Planting pinyin or kana drafts would push them onto undo
  // history and writing the sanitised value back mid-composition
  // can cancel the candidate window.
  const [compositionDraft, setCompositionDraft] = useState<string | null>(null);
  const composingRef = useRef(false);
  const compositionCommitRef = useRef<{ value: string; at: number } | null>(null);
  const [birthStartIndex, setBirthStartIndex] = useState(0);
  const duoRef = useRef<ButterflyDuoState | null>(null);
  const perchesRef = useRef<Point[]>([]);
  const boundsRef = useRef<ButterflyBounds>({ minX: -600, maxX: 1600, minY: -600, maxY: 500 });
  // Bumps when the display font finishes loading, so glyph widths
  // and the x-height cap re-measure against the real serif.
  const [glyphVersion, setGlyphVersion] = useState(0);
  const viewportRef = useRef(viewportFit({ innerWidth: typeof window === 'undefined' ? 1280 : window.innerWidth, innerHeight: typeof window === 'undefined' ? 800 : window.innerHeight }));
  const [viewport, setViewport] = useState(() => viewportFit({
    innerWidth: typeof window === 'undefined' ? STAGE_WIDTH : window.innerWidth,
    innerHeight: typeof window === 'undefined' ? STAGE_HEIGHT : window.innerHeight,
    visualWidth: typeof window === 'undefined' ? undefined : window.visualViewport?.width,
    visualHeight: typeof window === 'undefined' ? undefined : window.visualViewport?.height,
    visualOffsetTop: typeof window === 'undefined' ? undefined : window.visualViewport?.offsetTop,
    visualScale: typeof window === 'undefined' ? undefined : window.visualViewport?.scale,
  }));
  const inputRef = useRef<HTMLInputElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [dockHeight, setDockHeight] = useState(104);
  const toastTimer = useRef<number | undefined>(undefined);
  const toastDeadlineRef = useRef(0);
  const toastRemainingRef = useRef(0);
  const helpCloseRef = useRef<HTMLButtonElement | null>(null);
  const helpReturnFocusRef = useRef<HTMLElement | null>(null);
  const helpKeyboardRef = useRef(false);
  const sliderKeyboardRef = useRef(false);
  const moreDismissAtRef = useRef(0);
  const posterFocusTokenRef = useRef(0);
  const exportReturnFocusRef = useRef<HTMLElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; pointerType: string; startX: number; startY: number; lastX: number; lastY: number; pruning: boolean; historyPushed: boolean; inputWasActive: boolean } | null>(null);
  const lastPruneAtRef = useRef(0);
  const pinchAtRef = useRef(0);
  const clickBurstIdRef = useRef(0);
  const tapNonceRef = useRef(0);
  const lastVisitorSummonRef = useRef(0);
  const cometSummonTimerRef = useRef(0);
  const lastSnipAtRef = useRef(0);
  const pendingGravityRef = useRef<Point | null>(null);
  const gravityRafRef = useRef(0);
  const lastGravityPaintRef = useRef(0);
  const sceneRef = useRef<Scene | null>(null);
  const previousSceneRef = useRef<{ scene: Scene; fit: SceneFit; seed: number } | null>(null);
  const previousCosmicRef = useRef<{ scene: CosmicSceneModel; fit: SceneFit; seed: number } | null>(null);
  const previousBirthTextRef = useRef<{ text: string; seed: number } | null>(null);
  // Birth-drop timers live in a registry, not effect cleanup:
  // the next keystroke or a keyboard refit used to cancel the
  // drops for every letter except the last one typed.
  const birthTimersRef = useRef<Set<number>>(new Set());
  const fitRef = useRef<{ scale: number; tx: number; ty: number }>({ scale: 1, tx: 0, ty: 0 });
  const previousTextRef = useRef(state.text);
  const posterEditHistoryRef = useRef(false);
  const helpOpenRef = useRef(false);
  const moreOpenRef = useRef(false);
  // Back-button sentinels for Poster, Export and Help. A direct
  // Poster link owns no sentinel, so Back leaves as the tapper
  // expects; layers opened here push one same-URL entry each.
  const overlayStackRef = useRef<OverlayEntry[]>(restoredOverlay.stack);
  const historyIndexRef = useRef(restoredOverlay.index);
  const expectedPopRef = useRef(0);
  const popstateSyncRef = useRef(false);
  const suppressGhostRef = useRef(false);
  // Suppression belongs to one commit only. Expire it after the
  // effects run so a later backspace keeps its pop even when the
  // suppressed commit was longer, equal, or reduced-motion.
  const suppressGhostOnce = useCallback(() => {
    suppressGhostRef.current = true;
    window.setTimeout(() => { suppressGhostRef.current = false; }, 0);
  }, []);
  const ghostKeyRef = useRef(0);
  const preloaderLettersRef = useRef(0);
  // Synchronous mirror of "intro still running" for event
  // handlers. The key handler is a passive effect, so for a
  // beat after the intro ends its closure still sees the
  // preloader as active and eats the first typed letter.
  // The interval and cancelPreloader clear this ref in the
  // same tick they end the intro, before any key can land.
  const preloaderActiveRef = useRef(Boolean(initialPreloader()));
  // The settle beat after TYPEVERSE has backspaced away: the
  // stage is already empty, so typing then must land as
  // typing, not be consumed as an intro skip.
  const preloaderSettlingRef = useRef(false);

  const theme = BACKGROUNDS[state.background];
  // Browser chrome follows the palette, not just the palette
  // the page happened to load with.
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme.page);
  }, [theme.page]);
  // The dock reports its real height. Hint position and the
  // stage reserve read it, so they cannot drift from the
  // rendered chrome again under font scaling or safe areas.
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const height = Math.round(dock.getBoundingClientRect().height);
      setDockHeight((current) => (Math.abs(current - height) > 0.5 ? height : current));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    return () => observer.disconnect();
  });
  // During the preloader the stage shows TYPEVERSE growing and backspacing
  // in the current theme, while the user's own word waits untouched.
  const displayText = preloader ? PRELOADER_WORD.slice(0, preloader.letters) : state.text;
  // Anchors use advances measured from the loaded font, so plants
  // root on real glyph edges whichever serif renders.
  const glyphs = useMemo(
    () => measureGlyphs(displayText, state.typeface),
    // glyphVersion re-measures once the display font arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [displayText, glyphVersion, state.typeface],
  );
  // The preloader word stays on one line, scaled down whole.
  viewportRef.current = viewport;
  const mobileLayout = viewport.width < 700 && !preloader;
  const stageLineWidth = useMemo(() => {
    if (preloader) return Number.POSITIVE_INFINITY;
    if (mobileLayout) return mobileWrapLineWidth(displayText);
    const whole = graphemeUnits(displayText)
      .reduce((sum, char) => sum + (glyphs.widths[char] ?? 0), 0);
    return desktopWrapLineWidth(displayText, whole, viewport.width);
  }, [displayText, glyphs, mobileLayout, preloader, viewport.width]);
  const naturalWidth = useMemo(() => {
    if (!Number.isFinite(stageLineWidth)) {
      return graphemeUnits(displayText).reduce((sum, char) => sum + (glyphs.widths[char] ?? 0), 0);
    }
    // Fit the widest wrapped line, not the whole phrase. Fitting
    // the phrase is what squeezed every glyph to 0.45 on phones
    // and condensed long desktop phrases into one ribbon.
    return layoutText(displayText, glyphs.widths, stageLineWidth)
      .reduce((widest, anchor) => Math.max(widest, anchor.x + anchor.width / 2), 0);
  }, [displayText, glyphs, stageLineWidth]);
  const fitInfo = useMemo(
    () => typeFit(displayText, naturalWidth, viewport.width, viewport.height, state.typeface),
    [displayText, naturalWidth, viewport, state.typeface],
  );
  const isCosmic = state.world === 'cosmic';
  // Only the active world generates on each keystroke. The other
  // world's scene is built when it is actually shown, exported
  // or posterised, never speculatively on a low-end phone.
  const scene = useMemo(
    () => (isCosmic ? null : generateBloomScene(
      displayText,
      state.seed,
      condenseWidths(glyphs.widths, fitInfo.condense),
      stageLineWidth,
    )),
    [isCosmic, displayText, state.seed, glyphs, fitInfo.condense, stageLineWidth],
  );
  const cosmicScene = useMemo(
    () => (isCosmic ? generateCosmicScene(
      displayText,
      state.seed,
      condenseWidths(glyphs.widths, fitInfo.condense),
      stageLineWidth,
    ) : null),
    [isCosmic, displayText, state.seed, glyphs, fitInfo.condense, stageLineWidth],
  );
  const activeScene = isCosmic ? cosmicScene : scene;
  const prunedSet = useMemo(() => new Set(state.prunedIds), [state.prunedIds]);
  const viewBox = useMemo(() => stageViewBox(viewport.width, viewport.height), [viewport]);
  const fit = useMemo(
    () => fitScene(activeScene ?? { contentWidth: 0, lineCount: 1, lineHeight: 380 }, viewBox, fitInfo, isCosmic, dockHeight),
    [activeScene, viewBox, fitInfo, isCosmic, dockHeight],
  );
  const exportFit = useMemo(() => {
    const stage = typeFit(displayText, naturalWidth, STAGE_WIDTH, STAGE_HEIGHT, state.typeface);
    return fitScene(
      activeScene ?? { contentWidth: 0, lineCount: 1, lineHeight: 380 },
      { x: 0, y: 0, width: STAGE_WIDTH, height: STAGE_HEIGHT },
      { ...stage, condense: stage.condense, capSquash: stage.capSquash },
    );
  }, [activeScene, displayText, naturalWidth, fitInfo]);
  sceneRef.current = scene;
  fitRef.current = { scale: fit.scale, tx: fit.tx, ty: fit.ty };
  if (scene?.butterfly) {
    perchesRef.current = scene.butterfly.perches
      .filter((perch) => !prunedSet.has(perch.plantId));
  }
  boundsRef.current = {
    minX: (viewBox.x - fit.tx) / fit.scale,
    maxX: (viewBox.x + viewBox.width - fit.tx) / fit.scale,
    minY: (viewBox.y - fit.ty) / fit.scale,
    maxY: (viewBox.y + viewBox.height - fit.ty) / fit.scale,
  };

  // Plain typing survives a reload in the same tab. Clearing
  // the words clears the draft; a new tab opens blank.
  const sessionDraftRef = useRef<string | null>(null);
  // A shared or Poster arrival must not overwrite this tab's
  // own unshared draft. The draft write arms only after the
  // first local change away from the arrival snapshot.
  const draftGuardRef = useRef<{ armed: boolean; arrival: string } | null>(null);
  if (draftGuardRef.current === null) {
    const arrived = typeof window === 'undefined'
      ? {} : decodeSharedState(locationPathSearch());
    const arrivedShared = Boolean(arrived.text?.trim())
      || arrived.mode === 'poster';
    draftGuardRef.current = {
      armed: !arrivedShared,
      arrival: JSON.stringify(state),
    };
  }
  useEffect(() => {
    const guard = draftGuardRef.current!;
    if (!guard.armed) {
      if (JSON.stringify(state) === guard.arrival && !pendingStyleRef.current) {
        // Keep the stored draft exactly as it was, pagehide
        // flush included.
        try {
          sessionDraftRef.current = window.sessionStorage.getItem(SESSION_DRAFT_KEY);
        } catch { sessionDraftRef.current = null; }
        return;
      }
      guard.armed = true;
    }
    const draft = encodeSessionDraft({
      text: state.text, background: state.background,
      backgroundChosen: state.backgroundChosen,
      backgroundMode: state.backgroundMode, seed: state.seed,
      style: styleMode, styleParams: pendingStyleRef.current ?? styleParams,
      prunedIds: state.prunedIds, world: state.world, typeface: state.typeface,
    });
    sessionDraftRef.current = draft;
    // Debounce the storage write off the typing path; the
    // pagehide flush below keeps reload exact.
    const timer = window.setTimeout(() => {
      try {
        if (draft) window.sessionStorage.setItem(SESSION_DRAFT_KEY, draft);
        else window.sessionStorage.removeItem(SESSION_DRAFT_KEY);
      } catch { /* storage blocked: typing still works */ }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [state, styleMode, styleParams, sliderDraft]);
  // Instant reload or close inside the same frame as the last
  // keystroke must not lose it: flush the draft synchronously.
  useEffect(() => {
    const flushDraft = () => {
      try {
        const draft = sessionDraftRef.current;
        if (draft) window.sessionStorage.setItem(SESSION_DRAFT_KEY, draft);
        else window.sessionStorage.removeItem(SESSION_DRAFT_KEY);
      } catch { /* storage blocked */ }
    };
    const flushHidden = () => { if (document.hidden) flushDraft(); };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', flushHidden);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', flushHidden);
    };
  }, []);

  // Palette and style parameters live in the URL like the
  // reference, updating immediately and preserving other params.
  useEffect(() => {
    if (preloader) return;
    // Trailing debounce: fast typing used to rewrite the address
    // bar on every keystroke. Share builds its own URL, so a
    // 250ms lag here is invisible and keeps keystrokes cheap.
    const syncUrl = () => {
    // One encoder for share and address bar: look choices are
    // slug segments, and old query links rewrite to slugs on
    // arrival. Plain typing gains no t until Share or Poster.
    const url = encodeSharedState(
      {
        text: sharedSync ? state.text : '',
        background: state.background,
        backgroundChosen: state.backgroundChosen,
        backgroundMode: state.backgroundMode,
        seed: state.seed, style: styleMode,
        styleParams: pendingStyleRef.current ?? styleParams,
        prunedIds: sharedSync ? state.prunedIds : [],
        world: state.world, mode, posterPreset,
        typeface: state.typeface,
      },
      window.location.href,
    );
    window.history.replaceState(window.history.state, '', url);
    };
    const timer = window.setTimeout(syncUrl, 250);
    // Reload or close inside the debounce used to restore the
    // previous address-bar state and lose the last edit, which
    // breaks the Poster promise that reload keeps studio work.
    const flushUrl = () => syncUrl();
    const flushHidden = () => { if (document.hidden) syncUrl(); };
    window.addEventListener('pagehide', flushUrl);
    document.addEventListener('visibilitychange', flushHidden);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', flushUrl);
      document.removeEventListener('visibilitychange', flushHidden);
    };
  }, [state.background, state.backgroundChosen, state.backgroundMode, state.text, state.seed, state.prunedIds, state.world, state.typeface, styleMode, styleParams, preloader, sharedSync, mode, posterPreset]);

  // Keep the chunk-recovery URL exact. This is not the address
  // bar: plain typing still gains no t parameter until a share,
  // a Poster visit, or a deploy forces the recovery reload.
  useEffect(() => {
    const flush = () => {
    window.__typeverseRecoveryUrl = encodeSharedState(
      {
        text: state.text, background: state.background,
        backgroundChosen: state.backgroundChosen,
        backgroundMode: state.backgroundMode, seed: state.seed,
        style: styleMode, styleParams: pendingStyleRef.current ?? styleParams,
        prunedIds: state.prunedIds, world: state.world,
        mode: exportOpen && exportOrigin === 'poster' ? 'poster' : mode,
        posterPreset, typeface: state.typeface,
      },
      window.location.href,
    );
    return window.__typeverseRecoveryUrl;
    };
    window.__typeverseFlushRecovery = flush;
    const timer = window.setTimeout(flush, 250);
    return () => window.clearTimeout(timer);
  }, [state, styleMode, styleParams, sliderDraft, mode, posterPreset, exportOpen, exportOrigin]);

  // Caret hides once a word settles on desktop. A trailing
  // space or an open phone keyboard keeps a subtle caret, so
  // the typer always knows where the next letter lands.
  const showStageCaret = Boolean(preloader) || state.text.length === 0
    || state.text.endsWith(' ') || viewport.keyboardOpen;
  useEffect(() => {
    setCaretDim(!preloader && state.text.length > 0);
  }, [state.text, preloader]);

  const spawnDrops = useCallback((drops: PopDrop[]) => {
    if (drops.length === 0) return;
    setPopDrops((current) => [...current, ...drops].slice(-qualityRef.current.maxPopDrops));
  }, []);

  const detachHead = useCallback((
    plantBase: Point,
    head: Scene['plants'][number]['extraHeads'][number],
    fromFit: SceneFit,
    kind: FallingKind,
    dropCount = 4,
  ) => {
    const x = plantBase.x + head.x;
    const y = plantBase.y + head.y;
    const fitArg = { scale: fromFit.scale, tx: fromFit.tx, ty: fromFit.ty };
    const bloom = BLOOM_MOTION;
    const motionScale = (kind === 'edit' ? bloom.pruneMotion : bloom.bloomPop) / 100;
    const rose = makeFallingRose(
      head, x, y, Math.random, fitArg, kind, bloom.bloomPop / 100, motionScale,
    );
    setFallingRoses((current) => (kind === 'edit'
      ? [...current.filter((item) => item.kind === 'edit'), rose].slice(-qualityRef.current.maxFalling)
      : [...current.filter((item) => item.kind === 'ambient').slice(-1),
        ...current.filter((item) => item.kind === 'edit'), rose].slice(-(qualityRef.current.maxFalling + 2))));
    spawnDrops(makePopDrops(x, y, dropCount, Math.random, fitArg, bloom.bloomPop / 100, motionScale));
  }, [spawnDrops]);

  /** Flowers pop off with a few drops, on backspace, Enter,
   * pruning and ambient shedding alike. No plain fade. */
  const detachRoses = useCallback((
    fromScene: Scene,
    ids: string[],
    fromFit: SceneFit,
    kind: FallingKind = 'edit',
  ) => {
    const idSet = new Set(ids);
    let heads = 0;
    for (const plant of fromScene.plants) {
      if (!idSet.has(plant.id)) continue;
      const plantHeads = [
        ...(plant.flower ? [plant.flower] : []),
        ...plant.extraHeads,
      ];
      for (const head of plantHeads) {
        heads += 1;
        if (heads > qualityRef.current.maxFalling) break;
        detachHead(plant.base, head, fromFit, kind, kind === 'edit' ? 4 : 5);
      }
    }
  }, [detachHead]);

  const addGhost = useCallback((ghostScene: Scene, ids: string[], ghostFit: SceneFit) => {
    if (ids.length === 0) return;
    ghostKeyRef.current += 1;
    const key = ghostKeyRef.current;
    setGhosts((current) => [
      ...current.slice(-3),
      { key, scene: ghostScene, ids: new Set(ids), fit: ghostFit },
    ]);
    window.setTimeout(() => {
      setGhosts((current) => current.filter((ghost) => ghost.key !== key));
    }, motionDuration(BIRTH_TIMING.unGrowMs, BLOOM_MOTION.pruneMotion) + 60);
  }, []);

  const addCosmicGhost = useCallback((ghostScene: CosmicSceneModel, ids: string[], ghostFit: SceneFit) => {
    if (ids.length === 0) return;
    ghostKeyRef.current += 1;
    const key = ghostKeyRef.current;
    setCosmicGhosts((current) => [
      ...current.slice(-3),
      { key, scene: ghostScene, ids: new Set(ids), fit: ghostFit },
    ]);
    window.setTimeout(() => {
      setCosmicGhosts((current) => current.filter((ghost) => ghost.key !== key));
    }, motionDuration(620, COSMIC_MOTION.collapseSpeed) + 60);
  }, []);

  /** A Cosmic system collapses into stardust: shards burst off the
   * body while the orbit retracts in the ghost layer. No fade. */
  const burstStardust = useCallback((
    fromScene: CosmicSceneModel,
    ids: string[],
    fromFit: SceneFit,
    perBody = 7,
  ) => {
    const idSet = new Set(ids);
    const fitArg = { scale: fromFit.scale, tx: fromFit.tx, ty: fromFit.ty };
    const bodies = fromScene.systems.filter((system) => idSet.has(system.id)).slice(0, qualityRef.current.maxFalling);
    const collapse = COSMIC_MOTION.collapseSpeed;
    spawnDrops(bodies.flatMap((system) => makePopDrops(
      system.body.x, system.body.y, perBody, Math.random, fitArg,
      1.05 * collapse / 100, collapse / 100,
    )));
  }, [spawnDrops]);

  // Un-grow on backspace, enter and preloader backspacing: when
  // the new text is a shorter prefix of the old, the removed plant
  // reverses its birth over about 150ms while the letter and
  // recentring are already instant. Undo and regrow suppress it:
  // undo restores instantly with no replay either way.
  useEffect(() => {
    if (!scene) return;
    const previous = previousSceneRef.current;
    previousSceneRef.current = { scene, fit, seed: state.seed };
    if (!previous || reducedMotion || isCosmic) return;
    if (suppressGhostRef.current) {
      suppressGhostRef.current = false;
      return;
    }
    if (previous.seed !== state.seed) return;
    const before = previous.scene.text;
    const after = scene.text;
    if (after.length >= before.length || !before.startsWith(after)) return;
    const removed = removedGrowthIds(previous.scene, scene)
      .filter((id) => !prunedSet.has(id));
    if (removed.length === 0) return;
    addGhost(previous.scene, removed, previous.fit);
    // Backspace pops: flowers burst off with drops and fall
    // while stem and leaves un-grow in the ghost layer.
    detachRoses(previous.scene, removed, previous.fit);
  }, [scene, fit, state.seed, reducedMotion, prunedSet, addGhost, detachRoses, preloader, isCosmic]);

  // Cosmic collapse on backspace and preloader backspacing: the
  // removed system shrinks into its anchor while stardust shards
  // burst off the body. Letter and recentring stay instant.
  useEffect(() => {
    if (!cosmicScene) return;
    const previous = previousCosmicRef.current;
    previousCosmicRef.current = { scene: cosmicScene, fit, seed: state.seed };
    if (!previous || reducedMotion || !isCosmic) return;
    if (suppressGhostRef.current) {
      suppressGhostRef.current = false;
      return;
    }
    if (previous.seed !== state.seed) return;
    const before = previous.scene.text;
    const after = cosmicScene.text;
    if (after.length >= before.length || !before.startsWith(after)) return;
    const present = new Set(cosmicGrowthIds(cosmicScene));
    const removed = cosmicGrowthIds(previous.scene).filter((id) => !present.has(id));
    if (removed.length === 0) return;
    addCosmicGhost(previous.scene, removed, previous.fit);
    burstStardust(previous.scene, removed, previous.fit);
  }, [cosmicScene, fit, state.seed, reducedMotion, isCosmic, addCosmicGhost, burstStardust]);

  // Birth pops too: a few drops jump off each new rose as it
  // blooms open, timed to the rose delay rather than the key.
  useEffect(() => {
    if (!scene && !cosmicScene) return;
    const previous = previousBirthTextRef.current;
    previousBirthTextRef.current = { text: displayText, seed: state.seed };
    const before = previous?.text ?? '';
    const after = displayText;
    // Delete, clear, reseed or reduced motion cancels pending
    // birth drops; appending and refits never do.
    if (!previous || reducedMotion || previous.seed !== state.seed
      || after.length < before.length || !after.startsWith(before)) {
      for (const timer of birthTimersRef.current) window.clearTimeout(timer);
      birthTimersRef.current.clear();
      return;
    }
    if (after.length <= before.length) return;
    const schedule = (spawn: (fitArg: { scale: number; tx: number; ty: number }) => void, delayMs: number) => {
      if (birthTimersRef.current.size >= 12) return;
      const timer = window.setTimeout(() => {
        birthTimersRef.current.delete(timer);
        spawn(fitRef.current);
      }, delayMs);
      birthTimersRef.current.add(timer);
    };
    if (isCosmic) {
      const freshSystems = (cosmicScene?.systems ?? [])
        .filter((system) => system.characterIndex >= graphemeLength(before))
        .slice(0, 5);
      if (freshSystems.length === 0) return;
      schedule((fitArg) => spawnDrops(freshSystems.flatMap((system) => makePopDrops(
        system.body.x, system.body.y, 3, Math.random, fitArg,
        0.6 * COSMIC_MOTION.birthSpeed / 100, COSMIC_MOTION.birthSpeed / 100,
      ))), motionDuration(760, COSMIC_MOTION.birthSpeed));
      return;
    }
    if (!scene) return;
    // Fresh by character index, like Cosmic. Diffing
    // plant ids against previousSceneRef never worked: the ghost
    // effect above advances that ref to the current scene first,
    // so the diff was always empty and birth drops never spawned.
    const fresh = scene.plants.filter(
      (plant) => plant.characterIndex >= graphemeLength(before)
        && !stillIds.has(plant.id) && plant.flower,
    ).slice(0, 5);
    if (fresh.length === 0) return;
    schedule((fitArg) => spawnDrops(fresh.flatMap((plant) => makePopDrops(
      plant.base.x + plant.flower!.x,
      plant.base.y + plant.flower!.y,
      3,
      Math.random,
      fitArg,
      0.72 * BLOOM_MOTION.bloomPop / 100,
      BLOOM_MOTION.growthSpeed / 100,
    ))), motionDuration(980, BLOOM_MOTION.growthSpeed));
  }, [scene, cosmicScene, displayText, state.seed, reducedMotion, stillIds, spawnDrops, isCosmic]);

  const announce = useCallback((message: string) => {
    // Routine selections are already visible on the control.
    // Keep them for screen readers without covering artwork.
    setToastVisible(!/(selected|pinned|studio open|mode open|arrangement grown|reset to|visitor called|Comet visitor called|Butterfly visitor called|background on\.|background off\.)/.test(message));
    setToast(message);
    setToastNonce((current) => current + 1);
    window.clearTimeout(toastTimer.current);
    toastRemainingRef.current = 3200;
    toastDeadlineRef.current = Date.now() + 3200;
    if (!helpOpenRef.current) {
      toastTimer.current = window.setTimeout(() => setToast(''), 3200);
    }
  }, []);

  // A retired-link landing toast is initial state, so announce
  // never started its expiry timer. Give it one.
  useEffect(() => {
    if (!toast) return;
    window.clearTimeout(toastTimer.current);
    toastRemainingRef.current = 5200;
    toastDeadlineRef.current = Date.now() + 5200;
    if (!helpOpenRef.current) {
      toastTimer.current = window.setTimeout(() => setToast(''), 5200);
    }
    return () => window.clearTimeout(toastTimer.current);
    // Mount only: later toasts run on announce's own timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Any look change makes a just-copied link stale.
    setShareDone('');
  }, [state, styleMode, styleParams, mode, posterPreset]);

  useEffect(() => {
    helpOpenRef.current = helpOpen;
    if (helpOpen) {
      dragRef.current = null;
      helpCloseRef.current?.focus({ preventScroll: true });
      // Stage animation pauses under Help, so transient timers
      // must not expire unseen behind it. Toast keeps its
      // remaining time; short-lived ghosts, bursts and tap
      // pulses finish cleanly instead of resuming stale.
      if (toastDeadlineRef.current > 0) {
        toastRemainingRef.current = Math.max(600, toastDeadlineRef.current - Date.now());
        window.clearTimeout(toastTimer.current);
      }
      setGhosts([]);
      setCosmicGhosts([]);
      setClickBursts([]);
      setTappedPlant(null);
      setTappedSystem(null);
      window.clearTimeout(cometSummonTimerRef.current);
      setCometSummoned(false);
    } else if (toastRemainingRef.current > 0) {
      const remaining = toastRemainingRef.current;
      toastRemainingRef.current = 0;
      toastDeadlineRef.current = Date.now() + remaining;
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(''), remaining);
    }
  }, [helpOpen]);

  useEffect(() => { moreOpenRef.current = moreOpen; }, [moreOpen]);

  // Secondary actions live in one More menu. It closes on an
  // outside tap or Escape and returns focus to its trigger.
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!moreMenuRef.current?.contains(target)
        && !moreButtonRef.current?.contains(target)) {
        setMoreOpen(false);
        // A stage tap that only dismisses the menu must not also
        // play the artwork or reopen a dismissed keyboard. Stamp
        // it in capture phase, before the stage handlers run.
        // Taps on real controls keep their normal action.
        if (!(target as HTMLElement).closest?.('button, input, a')) {
          moreDismissAtRef.current = Date.now();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [moreOpen]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Pause CSS animation work in a hidden tab. RAF loops already
  // stop there; this stops the compositor keeping sway, twinkle
  // and aurora layers alive for a page nobody can see.
  useEffect(() => {
    const update = () => setDocumentPaused(document.hidden);
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  // Measured downgrade: sample real frame times in short windows
  // and step quality down if the device cannot hold them. It
  // never steps back up mid-session, so the look never oscillates.
  useEffect(() => {
    // Never downgrade mid-export or inside Poster: the spec
    // line promised a size, and shrinking it in the studio
    // after it was read breaks trust. Initial tier still
    // protects Poster preview comfort.
    if (qualityTier === 'low' || preloader || documentPaused
      || exportOpen || posterExporting || mode === 'poster') return;
    let raf = 0;
    let timer = 0;
    let cancelled = false;
    let badWindows = 0;
    const sample = () => {
      const frames: number[] = [];
      let last = performance.now();
      const tick = (now: number) => {
        if (cancelled) return;
        const delta = now - last;
        last = now;
        // Cap, never discard: a 120ms-frame device is exactly
        // the one that must downgrade, and discarding its frames
        // meant it never collected enough evidence.
        if (delta > 0 && delta < 1000) frames.push(Math.min(delta, 100));
        if (frames.length >= 60) {
          // Two consecutive bad windows before stepping down:
          // one hitch must not thin the stage for the session.
          setQualityTier((current) => {
            const decision = qualityDowngradeDecision(current, frames, badWindows);
            badWindows = decision.badWindows;
            return decision.tier;
          });
          timer = window.setTimeout(sample, badWindows > 0 ? 4000 : 25000);
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    timer = window.setTimeout(sample, 900);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [qualityTier, preloader, documentPaused, exportOpen, posterExporting, mode]);

  // Idle prefetch only where it is free: never on low quality,
  // which already covers data saver and tiny-memory devices.
  useEffect(() => {
    if (!quality.prefetch || preloader || mode !== 'type') return;
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (connection?.saveData || connection?.effectiveType === '2g'
      || connection?.effectiveType === 'slow-2g'
      || connection?.effectiveType === '3g') return;
    const load = () => {
      void loadBloomScene(true).catch(() => {});
      void loadCosmicScene(true).catch(() => {});
      void loadExportPanel(true).catch(() => {});
      void loadPoster(true).catch(() => {});
      // Typefaces too: a tap on the bar should swap the
      // voice instantly, never show fallback glyphs first
      // and jump when the real face arrives.
      for (const id of TYPEFACE_ORDER) registerTypeface(id);
    };
    const idle = window.requestIdleCallback?.(load, { timeout: 2500 });
    const timer = idle === undefined ? window.setTimeout(load, 1400) : 0;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
    };
  }, [quality.prefetch, preloader, mode]);

  // Load the selected typeface (lazily registered), then
  // re-measure glyphs against the real face. Only a resolved
  // load with actual faces counts as ready: measuring a
  // fallback would misalign plants from letters, so until
  // then the face's advance table holds proportions.
  useEffect(() => {
    let cancelled = false;
    const remeasure = () => {
      if (cancelled) return;
      clearGlyphCache();
      setGlyphVersion((current) => current + 1);
    };
    const id = state.typeface;
    registerTypeface(id);
    const face = TYPEFACES[id];
    const tryFace = () => {
      document.fonts?.load(`${face.weight} 220px "${face.family}"`)
        .then((faces) => {
          if (faces.length > 0) {
            setTypefaceReady(id, true);
            remeasure();
          }
        })
        .catch(() => {});
    };
    tryFace();
    document.fonts?.ready.then(tryFace).catch(() => {});
    const onLoadingDone = () => { tryFace(); remeasure(); };
    document.fonts?.addEventListener?.('loadingdone', onLoadingDone);
    return () => {
      cancelled = true;
      document.fonts?.removeEventListener?.('loadingdone', onLoadingDone);
    };
  }, [state.typeface]);

  useEffect(() => {
    let raf = 0;
    // Tallest height per width bucket. Rotating with the Android
    // keyboard open used to reset the baseline to the shrunk
    // height, so the app thought the keyboard had closed.
    const buckets = new Map<number, number>();
    let baseline = { width: window.innerWidth, height: window.innerHeight };
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // The visible height, not the layout height: when the
        // mobile keyboard overlays the stage (iOS) the garden
        // refits above it instead of hiding behind it. Pinch
        // zoom reports a scale and is ignored, so zooming never
        // refits the word under the fingers.
        const visual = window.visualViewport;
        const coarse = window.matchMedia?.('(pointer: coarse)').matches;
        if (!coarse) {
          baseline = { width: window.innerWidth, height: window.innerHeight };
        } else {
          let tallest = buckets.get(window.innerWidth);
          if (tallest === undefined) {
            // First sight of this width with the keyboard already
            // up (rotation): seed from the shrunk height so the
            // keyboard still reads as open.
            tallest = document.activeElement === inputRef.current
              && viewportRef.current.keyboardOpen
              ? Math.round(window.innerHeight / 0.62)
              : window.innerHeight;
          }
          tallest = Math.max(tallest, window.innerHeight);
          buckets.set(window.innerWidth, tallest);
          baseline = { width: window.innerWidth, height: tallest };
        }
        const next = viewportFit({
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          visualWidth: visual?.width,
          visualHeight: visual?.height,
          visualOffsetTop: visual?.offsetTop,
          visualScale: visual?.scale,
          baselineWidth: coarse ? baseline.width : undefined,
          baselineHeight: coarse ? baseline.height : undefined,
        });
        setViewport((current) => (
          current.width === next.width && current.height === next.height
            && current.offsetTop === next.offsetTop
            && current.keyboardOpen === next.keyboardOpen
            ? current
            : next
        ));
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, []);

  useEffect(() => {
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const cancelPreloader = useCallback(() => {
    preloaderActiveRef.current = false;
    preloaderSettlingRef.current = false;
    setPreloader((current) => {
      if (current) {
        preloaderLettersRef.current = 0;
        if (!current.chromeVisible) setChromePop(true);
      }
      return null;
    });
  }, []);

  // Preloader, once when the site loads: TYPEVERSE types on a blank
  // stage with no chrome at all. The moment the word is complete the
  // whole screen UI pops up, then the word backspaces away letter by
  // letter, each plant vanishing instantly with its letter.
  useEffect(() => {
    if (!preloader) return;
    if (reducedMotion) {
      cancelPreloader();
      return;
    }
    const timing = INTRO_TIMING;
    const startedAt = performance.now();
    preloaderLettersRef.current = 0;
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - startedAt;
      const frame = preloaderFrame(elapsed, timing);
      // Each backspace removes a letter and its plant instantly,
      // exactly like backspacing in the garden itself.
      preloaderLettersRef.current = frame.letters;
      if (elapsed >= preloaderDuration(timing)) {
        window.clearInterval(timer);
        preloaderActiveRef.current = false;
        preloaderSettlingRef.current = false;
        setPreloader(null);
        preloaderLettersRef.current = 0;
        if (!helpOpenRef.current && !moreOpenRef.current
          && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
          inputRef.current?.focus({ preventScroll: true });
        }
      } else {
        if (frame.phase === 'done') {
          preloaderActiveRef.current = false;
          preloaderSettlingRef.current = true;
        }
        setPreloader((current) => {
          if (current && !current.chromeVisible && frame.chromeVisible) setChromePop(true);
          return current
            ? { letters: frame.letters, phase: frame.phase, chromeVisible: frame.chromeVisible }
            : current;
        });
      }
    }, qualityTier === 'low' ? 80 : qualityTier === 'balanced' ? 50 : 40);
    return () => window.clearInterval(timer);
    // Run once on load; letters update through state inside the interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reducedMotion, cancelPreloader, qualityTier]);

  // The chrome pop plays once, when the whole screen appears.
  useEffect(() => {
    if (!chromePop) return;
    const timer = window.setTimeout(() => setChromePop(false), 900);
    return () => window.clearTimeout(timer);
  }, [chromePop]);

  const noteInteraction = useCallback(() => {
    setInteractionNonce((current) => current + 1);
  }, []);

  // Idle garden stays put apart from the butterflies and an
  // occasional rose popping a few drops off. The lonely
  // butterfly flies in from an edge, perches, hops, sometimes
  // leaves the screen and returns, and sometimes a second one
  // joins so the two play around the roses before the visitor
  // flies out and the lonely one settles again. Reduced motion
  // keeps one static perched butterfly and no visitor.
  const hasButterflyGarden = !isCosmic && Boolean(scene?.butterfly);
  // Reduced-motion pose derives from the current perch each
  // render. The stored pose went stale on regrow, prune, wrap
  // and RTL appends, leaving the butterfly on a vanished rose.
  const reducedPerch = reducedMotion && hasButterflyGarden
    ? scene?.butterfly?.perches.find((perch) => !prunedSet.has(perch.plantId))
    : undefined;
  const reducedButterflyPoses: ButterflyPose[] = reducedPerch ? [{
    x: reducedPerch.x, y: reducedPerch.y, angle: -90, bank: 0, wingOpen: 0.3,
    flapHz: 0, mode: 'perch', speed: 0, role: 'lonely', visible: true,
  }] : [];
  useEffect(() => {
    if (preloader || mode !== 'type' || exportOpen || helpOpen) return;
    if (reducedMotion) {
      duoRef.current = null;
      const perch = perchesRef.current[0];
      setButterflyPoses(hasButterflyGarden && perch ? [{
        x: perch.x, y: perch.y, angle: -90, bank: 0, wingOpen: 0.3,
        flapHz: 0, mode: 'perch', speed: 0, role: 'lonely', visible: true,
      }] : []);
      return;
    }
    if (!hasButterflyGarden && !duoRef.current) return;
    if (!duoRef.current) {
      duoRef.current = initialButterflyDuo(
        perchesRef.current, boundsRef.current, state.seed % 97,
      );
    }
    setButterflyPoses(duoPoses(duoRef.current));
    let raf = 0;
    let last = performance.now();
    let lastPaint = 0;
    let butterflyClock = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      // Hidden time must not jump the wander phase on return.
      butterflyClock += Math.min(dt, 0.05);
      if (duoRef.current) {
        duoRef.current = stepButterflyDuo(
          duoRef.current,
          hasButterflyGarden ? perchesRef.current : [],
          boundsRef.current,
          dt,
          butterflyClock,
          Math.random,
        );
        const poses = duoPoses(duoRef.current);
        // A perched butterfly barely moves: paint it at 8fps
        // instead of re-rendering the whole garden per frame.
        const interval = poses.length > 0
          && poses.every((pose) => pose.mode === 'perch')
          ? Math.max(120, qualityRef.current.frameIntervalMs)
          // Flying paint re-diffs the whole garden, so cap it
          // below display rate; wing motion stays smooth.
          : Math.max(qualityRef.current.tier === 'low' ? 66 : 33,
            qualityRef.current.frameIntervalMs);
        if (now - lastPaint >= interval) {
          lastPaint = now;
          setButterflyPoses(poses);
        }
        // Both away with no garden: stop until words regrow.
        if (!hasButterflyGarden && duoPoses(duoRef.current).length === 0) {
          duoRef.current = null;
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // Seed only picks the first entry side; the duo then lives
    // across scene changes so nobody teleports.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasButterflyGarden, preloader, mode, reducedMotion, exportOpen, helpOpen]);

  // Toggling reduced motion mid-fall used to freeze roses and
  // drops on stage forever. Clear them instead.
  useEffect(() => {
    if (!reducedMotion) return;
    setFallingRoses([]);
    setPopDrops([]);
  }, [reducedMotion]);

  // Popped roses and drops fall under gravity, then clear.
  useEffect(() => {
    if ((fallingRoses.length === 0 && popDrops.length === 0) || reducedMotion || exportOpen || helpOpen) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= qualityRef.current.frameIntervalMs) {
        const dt = (now - last) / 1000;
        last = now;
        setFallingRoses((current) => stepFallingRoses(current, dt));
        setPopDrops((current) => stepPopDrops(current, dt));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fallingRoses.length, popDrops.length, reducedMotion, exportOpen, helpOpen]);

  // Ambient shedding: every so often one rose pops a copy of
  // itself off with drops while the garden stays intact.
  useEffect(() => {
    if (reducedMotion || preloader || mode !== 'type' || exportOpen || helpOpen || documentPaused || isCosmic) return;
    if (!scene?.plants.some((plant) => plant.flower)) return;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        const live = sceneRef.current?.plants.filter(
          (plant) => plant.flower && !prunedSet.has(plant.id),
        ) ?? [];
        if (live.length > 0) {
          const plant = live[Math.floor(Math.random() * live.length)];
          detachHead(plant.base, plant.flower!, fit, 'ambient', 5);
        }
        schedule();
      }, (17000 + Math.random() * 13000) * (50 / BLOOM_MOTION.shed));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [reducedMotion, preloader, mode, exportOpen, helpOpen, documentPaused, scene, prunedSet, fit, detachHead, isCosmic]);

  // Ambient bloom: after a quiet wait the garden swells a little,
  // holds, then settles at the authored pace. Interaction
  // restarts the wait.
  useEffect(() => {
    const ambient = BLOOM_MOTION.ambient;
    if (
      reducedMotion || preloader || mode !== 'type' || exportOpen || helpOpen || isCosmic
      || documentPaused || qualityTier === 'low' || ambient <= 0
      || !scene?.plants.some((plant) => plant.flower)
    ) {
      setAmbientPhase('idle');
      return;
    }
    setAmbientPhase('idle');
    const pace = 50 / ambient;
    const timers: number[] = [];
    let cancelled = false;
    const cycle = () => {
      if (cancelled) return;
      timers.push(window.setTimeout(() => {
        if (cancelled) return;
        setAmbientCycle((current) => current + 1);
        setAmbientPhase('bloom');
        timers.push(window.setTimeout(() => {
          if (cancelled) return;
          setAmbientPhase('hold');
          timers.push(window.setTimeout(() => {
            if (cancelled) return;
            setAmbientPhase('wither');
            timers.push(window.setTimeout(() => {
              if (cancelled) return;
              setAmbientPhase('idle');
              cycle();
            }, 6000 * pace));
          }, 4500 * pace));
        }, 5500 * pace));
      }, 14000 * pace));
    };
    cycle();
    return () => {
      cancelled = true;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [
    reducedMotion, preloader, mode, exportOpen, helpOpen, isCosmic, documentPaused,
    qualityTier, interactionNonce, scene,
  ]);

  /** Typing always registers: every route back to the stage
   * refocuses the hidden input, and the key handler below also
   * catches keystrokes aimed at buttons and sliders. */
  const focusStage = useCallback((force = false, forTyping = false) => {
    // Keyboard activation keeps focus on the control used, so
    // tabbing to Cosmic and pressing Enter does not teleport
    // focus to the hidden input and restart the tab journey.
    // Pointer activation still refocuses, keeping the mobile
    // keyboard open.
    const active = document.activeElement as HTMLElement | null;
    if (!forTyping && active && active !== inputRef.current
      && active.matches('button, input[type="range"], a[href]')
      && active.matches(':focus-visible')) return;
    // A dismissed mobile keyboard stays dismissed when a control
    // is tapped. Tapping the stage itself still opens it.
    if (!force && !forTyping && window.matchMedia?.('(pointer: coarse)').matches
      && !viewportRef.current.keyboardOpen
      && document.activeElement !== inputRef.current) return;
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onWindowFocus = () => {
      // Alt-Tab back must not steal focus out of Help, the More
      // menu or a slider into the hidden input behind them.
      if (mode !== 'type' || exportOpen || helpOpen || moreOpen) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== inputRef.current) return;
      focusStage();
    };
    // Stage focus waits for tap pointerup/click. Focusing on
    // pointerdown reopened a dismissed keyboard at the start
    // of every prune, gravity and wind drag.
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [mode, exportOpen, helpOpen, moreOpen, focusStage]);

  const pushHistory = useCallback((snapshot: Snapshot) => {
    lookBurstRef.current = null;
    setHistory((current) => [...current.slice(-49), snapshot]);
    setFuture([]);
  }, []);

  const cancelPendingStyle = useCallback(() => {
    window.clearTimeout(styleCommitTimerRef.current);
    styleCommitTimerRef.current = 0;
    pendingStyleRef.current = null;
    sliderGestureRef.current = false;
    setSliderDraft(null);
  }, []);

  const flushPendingStyle = useCallback((): StyleParams => {
    const pending = pendingStyleRef.current;
    if (!pending) return styleParams;
    window.clearTimeout(styleCommitTimerRef.current);
    styleCommitTimerRef.current = 0;
    pendingStyleRef.current = null;
    sliderGestureRef.current = false;
    setSliderDraft(null);
    setStyleParams(pending);
    return pending;
  }, [setStyleParams, styleParams]);

  const currentSnapshot = useCallback((): Snapshot => ({
    ...state,
    styleParams: pendingStyleRef.current ?? state.styleParams,
  }), [state]);

  const updateWithHistory = useCallback((next: Snapshot, lookKind?: LookKind) => {
    editBurstRef.current = null;
    const now = Date.now();
    const coalesceLook = lookKind
      ? shouldCoalesceLook(lookBurstRef.current, lookKind, now)
      : false;
    const nextLookBurst: LookBurst | null = lookKind
      ? {
        kind: lookKind,
        at: now,
        startedAt: coalesceLook
          ? lookBurstRef.current!.startedAt
          : now,
      }
      : null;
    const pending = pendingStyleRef.current;
    if (pending) {
      window.clearTimeout(styleCommitTimerRef.current);
      styleCommitTimerRef.current = 0;
      pendingStyleRef.current = null;
      sliderGestureRef.current = false;
      setSliderDraft(null);
    }
    if (!coalesceLook) {
      pushHistory({ ...state, styleParams: pending ?? state.styleParams });
    } else {
      setFuture([]);
    }
    lookBurstRef.current = nextLookBurst;
    setState(pending && next.styleParams === state.styleParams
      ? { ...next, styleParams: pending }
      : next);
  }, [pushHistory, state]);

  // Preset taps are look changes: rapid browsing coalesces to
  // one undo step, and Undo reverts the preset, not the words.
  const changePosterPreset = useCallback((next: PosterPresetId) => {
    if (next === state.posterPreset) return;
    // A preset change ends the word-edit session, like every
    // other look change, so Undo steps preset and words apart.
    posterEditHistoryRef.current = false;
    updateWithHistory({ ...state, posterPreset: next }, 'poster-preset');
  }, [state, updateWithHistory]);

  const undo = useCallback(() => {
    if (posterExporting) {
      announce('Wait for the poster export to finish, or cancel it in the Poster panel');
      return;
    }
    const stored = history[history.length - 1];
    if (!stored) { announce('Nothing to undo yet'); return; }
    // A snapshot somehow carrying a retired world restores as
    // Cosmic, never as a scene that no longer exists.
    const previous = { ...stored, world: guardWorldId(stored.world) };
    cancelPreloader();
    noteInteraction();
    editBurstRef.current = null;
    lookBurstRef.current = null;
    posterEditHistoryRef.current = false;
    dragRef.current = null;
    cancelPendingStyle();
    setHistory((current) => current.slice(0, -1));
    setFuture((current) => [...current.slice(-49), state]);
    // Undo restores instantly: anything coming back is marked still,
    // so its rose does not replay the pop.
    // Id grammar, not a one-line generated scene: wrapped lines
    // carry inner tail ids a single-line snapshot never sees, and
    // those tails replayed their stem draw after undo.
    const visibleIds = (snapshot: Snapshot) => new Set(
      allGrowthIds(snapshot.text, snapshot.seed)
        .filter((id) => !snapshot.prunedIds.includes(id)),
    );
    const beforeIds = visibleIds(state);
    const restored = [...visibleIds(previous)].filter((id) => !beforeIds.has(id));
    setStillIds((current) => new Set([...current, ...restored]));
    // Undo is instant both ways: no un-grow, no birth replay.
    suppressGhostOnce();
    setGhosts([]);
    setCosmicGhosts([]);
    setGravityWell(null);
    setFallingRoses([]);
    setPopDrops([]);
    clearClickMotion();
    setState(previous);
    announce(snapshotChangeLabel(previous, state, 'Undone'));
    // Final Undo disables its own button; park focus on More
    // instead of reopening a dismissed phone keyboard. But a
    // keyboard Undo from the stage keeps stage focus, or the
    // next Space opens More instead of planting a space.
    if (mode === 'type') {
      if (history.length === 1 && document.activeElement !== inputRef.current) {
        moreButtonRef.current?.focus({ preventScroll: true });
      } else focusStage();
    }
  }, [cancelPreloader, history, state, noteInteraction, focusStage, announce, mode, cancelPendingStyle, posterExporting]);

  const redo = useCallback(() => {
    if (posterExporting) {
      announce('Wait for the poster export to finish, or cancel it in the Poster panel');
      return;
    }
    const storedNext = future[future.length - 1];
    if (!storedNext) { announce('Nothing to redo yet'); return; }
    const next = { ...storedNext, world: guardWorldId(storedNext.world) };
    cancelPreloader();
    noteInteraction();
    editBurstRef.current = null;
    lookBurstRef.current = null;
    posterEditHistoryRef.current = false;
    dragRef.current = null;
    cancelPendingStyle();
    setFuture((current) => current.slice(0, -1));
    setHistory((current) => [...current.slice(-49), state]);
    setStillIds(new Set(allGrowthIds(next.text, next.seed)));
    suppressGhostOnce();
    setGhosts([]);
    setCosmicGhosts([]);
    setGravityWell(null);
    setFallingRoses([]);
    setPopDrops([]);
    clearClickMotion();
    setState(next);
    announce(snapshotChangeLabel(next, state, 'Redone'));
    if (mode === 'type') focusStage();
  }, [cancelPreloader, future, state, noteInteraction, focusStage, announce, mode, cancelPendingStyle, posterExporting]);

  // Latest-handler refs: the listeners register once, instead
  // of tearing down and re-adding on every render (butterfly
  // frames included), while always seeing current state.
  const keyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const pasteRef = useRef<(event: ClipboardEvent) => void>(() => {});
  const dropRef = useRef<(text: string) => void>(() => {});
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // IME composition owns its keys: Enter confirms the
      // candidate, Backspace edits the composition. Neither may
      // clear the garden or delete a planted letter.
      if (isComposingEvent(event) || event.key === 'Dead') {
        // Composition or a dead key starting on a control must
        // land in the stage input, not vanish into the button.
        if (mode === 'type' && !exportOpen && !helpOpen
          && document.activeElement !== inputRef.current) {
          inputRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      // A held Gboard draft may carry no isComposing flag.
      // Shortcuts, Enter and Backspace must not act on planted
      // text while the draft is still uncommitted.
      if (composingRef.current || compositionDraft !== null) return;
      if ((event.ctrlKey || event.metaKey) && event.key === '/') {
        event.preventDefault();
        if (exportOpen || posterExporting) {
          announce('Wait for the export to finish, or cancel it first');
          return;
        }
        if (!helpOpen) helpReturnFocusRef.current = document.activeElement as HTMLElement | null;
        setMoreOpen(false);
        setHelpOpen((open) => !open);
        if (helpOpen) {
          window.setTimeout(
            () => (helpReturnFocusRef.current ?? moreButtonRef.current)?.focus({ preventScroll: true }), 0,
          );
        }
        return;
      }
      if (moreOpen && event.key === 'Escape') {
        event.preventDefault();
        setMoreOpen(false);
        moreButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      if (helpOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setHelpOpen(false);
          window.setTimeout(
            () => (helpReturnFocusRef.current ?? moreButtonRef.current)?.focus({ preventScroll: true }), 0,
          );
        }
        return;
      }
      if (event.key === 'Escape' && exportOpen && !exportExporting) {
        event.preventDefault();
        window.__typeverseChunkCancelledAt = Date.now();
        setExportOpen(false);
        window.setTimeout(() => focusStage(), 0);
        return;
      }
      if (event.key === 'Escape' && mode === 'poster' && !posterExporting) {
        event.preventDefault();
        window.__typeverseChunkCancelledAt = Date.now();
        switchMode('type');
        return;
      }
      // Alt shortcuts never steal plain typing: every letter
      // still grows the garden unless Alt is held deliberately.
      if (event.altKey && !event.ctrlKey && !event.metaKey && !exportOpen
        && (event.target as HTMLElement | null)?.id !== 'poster-words') {
        // Printed keycap wins on AZERTY; physical code only
        // when macOS Option turned the key into a glyph, and
        // a dead key starts composition, never a shortcut.
        const key = altShortcutKey(event.key, event.code);
        // Panel controls disable during a Poster export, so Alt
        // shortcuts must not bypass them: changing world or
        // regrowing mid-export would leave the preview showing
        // one artwork while the file saves another, and Alt+E
        // used to arm a hidden Export that popped open later.
        if (posterExporting) {
          // Share included: the native sheet can hide the tab
          // and trip the recorder hidden-tab abort.
          if (['b', 'c', 'e', 'm', 'p', 'r', 's', 'v', 'x'].includes(key)) {
            event.preventDefault();
            announce('Wait for the poster export to finish, or cancel it in the Poster panel');
          }
          return;
        }
        const actions: Record<string, () => void> = {
          b: () => changeWorld('bloom'),
          c: () => changeWorld('cosmic'),
          e: () => { cancelPreloader(); flushPendingStyle(); clearClickMotion(); setExportOrigin(mode); if (mode === 'poster') switchMode('type'); setExportOpen(true); },
          m: () => changeBackgroundMode(state.backgroundMode === 'minimal' ? 'themed' : 'minimal'),
          p: () => switchMode(mode === 'poster' ? 'type' : 'poster'),
          r: regrow,
          s: () => { void share(); },
          v: () => { summonVisitor('keyboard'); },
          x: () => { pruneOneStem(); },
        };
        if (actions[key]) {
          event.preventDefault();
          setMoreOpen(false);
          actions[key]();
          return;
        }
      }
      if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z')
        || (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'y')) {
        const target = event.target as HTMLElement | null;
        // Poster words keep native text undo. The global garden
        // undo used to hijack it and revert a whole snapshot.
        if (exportOpen || target?.id === 'poster-words'
          || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return;
        if (posterExporting) {
          event.preventDefault();
          announce('Wait for the poster export to finish, or cancel it in the Poster panel');
          return;
        }
        event.preventDefault();
        setMoreOpen(false);
        // Ctrl+Shift+Z and Ctrl+Y redo what Ctrl+Z undid.
        if (event.shiftKey || event.key.toLowerCase() === 'y') redo();
        else undo();
        return;
      }
      // Ctrl/Alt+Backspace deletes the last word, wherever focus
      // sits. The hidden input gets the same rule in its own
      // handler; buttons and sliders land here.
      if ((event.ctrlKey || event.metaKey || event.altKey) && event.key === 'Backspace'
        && mode === 'type' && !exportOpen && !helpOpen
        && event.target !== inputRef.current) {
        event.preventDefault();
        setMoreOpen(false);
        cancelPreloader();
        focusStage(false, true);
        handleTextChange(deleteLastWord(state.text));
        return;
      }
      if (preloaderSettlingRef.current
        && ([...event.key].length === 1 || event.key === 'Backspace' || event.key === 'Enter')) {
        // Settle beat: end the intro and let the keystroke
        // type normally instead of swallowing it as a skip.
        cancelPreloader();
      }
      // Any keypress skips the preloader. A printable first
      // keystroke also lands as typing: fast typers used to lose
      // their first letter to the intro skip.
      if (preloaderActiveRef.current && ((!event.metaKey && !event.ctrlKey && !event.altKey) || isAltGrPrintable(event))) {
        if ([...event.key].length === 1 || event.key === 'Backspace' || event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault();
          cancelPreloader();
          inputRef.current?.focus({ preventScroll: true });
          if ([...event.key].length === 1 && event.key !== ' ') {
            handleTextChange(state.text + event.key);
          }
        }
        return;
      }
      if (exportOpen) return;
      const target = event.target as HTMLElement | null;
      // Poster mode has its own words field; stage typing stays off.
      if (mode === 'poster') return;
      // AltGr characters type wherever focus sits. Other
      // Ctrl/Alt combinations stay shortcuts, not letters.
      if ((event.metaKey || event.ctrlKey || event.altKey)
        && !isAltGrPrintable(event)) return;
      const isStageInput = target === inputRef.current;
      if (isStageInput) return; // Native change handling types.
      const isRange = target instanceof HTMLInputElement && target.type === 'range';
      // A focused slider owns adjustment keys and Enter, so
      // Enter there cannot clear the garden. Typing keys still
      // belong to the stage: adjusting then typing must not
      // swallow the first word.
      if (isRange && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
        'Home', 'End', 'PageUp', 'PageDown', 'Enter'].includes(event.key)) return;
      const onButton = target?.tagName === 'BUTTON';
      const onMore = Boolean(target?.closest('.more-button, .more-menu'));
      if (event.key === 'Backspace') {
        event.preventDefault();
        setMoreOpen(false);
        focusStage(false, true);
        handleTextChange(removeLastCodePoint(state.text));
      } else if (event.key === 'Enter' && !onButton && !isRange) {
        event.preventDefault();
        // Holding Enter clears once, not a toast per repeat.
        if (event.repeat) return;
        setMoreOpen(false);
        focusStage();
        clearGarden();
      } else if ([...event.key].length === 1
        && !(onButton && event.key === ' '
          && (onMore || !state.text
            || (target as HTMLElement).matches(':focus-visible')))) {
        event.preventDefault();
        setMoreOpen(false);
        // First typed key moves focus to the hidden input, so
        // the following Space separates words instead of
        // reactivating the control the typer tabbed through.
        focusStage(false, true);
        handleTextChange(state.text + event.key);
      }
    };
    const onPaste = (event: ClipboardEvent) => {
      // Help is modal: pasting must not plant words behind it
      // or steal focus out of the dialog.
      if (mode === 'poster' || exportOpen || helpOpen) return;
      const target = event.target as HTMLElement | null;
      if (target === inputRef.current || target?.tagName === 'TEXTAREA') return;
      const pasted = event.clipboardData?.getData('text');
      if (!pasted) return;
      event.preventDefault();
      setMoreOpen(false);
      // A held IME draft commits first, or compositionend
      // would overwrite the paste and silently lose it.
      const baseText = composingRef.current || compositionDraft !== null
        ? commitComposition() : state.text;
      if (preloaderActiveRef.current) {
        // Pasting skips the intro and plants the pasted words,
        // instead of silently discarding them.
        cancelPreloader();
        const nextText = stripLeadingSpaces(sanitiseText(baseText + pasted));
        if (nextText) {
          const seed = seedForNewWord('', nextText, state.seed);
          setBirthStartIndex(0);
          updateWithHistory({ ...state, text: nextText, seed, prunedIds: [] });
        }
        inputRef.current?.focus({ preventScroll: true });
        return;
      }
      inputRef.current?.focus({ preventScroll: true });
      handleTextChange(baseText + pasted);
    };
    const onDropText = (text: string) => {
      if (mode === 'poster' || exportOpen || helpOpen || !text) return;
      setMoreOpen(false);
      const baseText = composingRef.current || compositionDraft !== null
        ? commitComposition() : state.text;
      if (preloaderActiveRef.current) cancelPreloader();
      inputRef.current?.focus({ preventScroll: true });
      handleTextChange(baseText + text);
    };
    dropRef.current = onDropText;
    keyDownRef.current = onKeyDown;
    pasteRef.current = onPaste;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keyDownRef.current(event);
    const onPaste = (event: ClipboardEvent) => pasteRef.current(event);
    // Dropping a file must not navigate away from the garden;
    // dropped text plants like a paste.
    const onDragOver = (event: DragEvent) => event.preventDefault();
    const onDrop = (event: DragEvent) => {
      const hasFiles = Boolean(event.dataTransfer?.types.includes('Files'));
      const target = event.target as HTMLElement | null;
      const editable = target?.closest('textarea, input:not([type="range"]), [contenteditable="true"]');
      // Text dropped into a real field (Poster words) inserts
      // at the cursor natively. Preventing it here silently
      // swallowed the drop.
      if (editable && !hasFiles) return;
      event.preventDefault();
      if (hasFiles) {
        announce('Files do not plant here. Drop text to plant it');
        return;
      }
      const text = event.dataTransfer?.getData('text/plain') ?? '';
      if (text && target?.closest('input[type="range"]')) {
        announce('Drop text on the stage to plant it');
        return;
      }
      if (text) dropRef.current(text);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const pruneStillIds = (nextText: string, nextSeed: number) => {
    setStillIds((current) => {
      if (current.size === 0) return current;
      const present = new Set(allGrowthIds(nextText, nextSeed));
      const kept = [...current].filter((id) => present.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  };

  const handleTextChange = (value: string) => {
    if (preloaderSettlingRef.current) cancelPreloader();
    // Native paste, dictation and IME commits arrive here
    // without a printable keydown. Skipping the intro must
    // keep their words, not discard the whole change.
    if (preloaderActiveRef.current) cancelPreloader();
    const nextText = normaliseTextInput(value);
    if (/\p{Extended_Pictographic}/u.test(value) && Date.now() - capAnnouncedAtRef.current > 4000) { capAnnouncedAtRef.current = Date.now(); announce('Letters grow here. Emoji do not'); }
    if (nextText === state.text) {
      // At the 48-character cap extra typing used to vanish
      // silently. Say so, at most once every few seconds.
      if (graphemeLength(value) > MAX_TEXT_LENGTH
        && graphemeLength(nextText) >= MAX_TEXT_LENGTH
        && Date.now() - capAnnouncedAtRef.current > 4000) {
        capAnnouncedAtRef.current = Date.now();
        announce(`${MAX_TEXT_LENGTH} characters is the stage limit. Backspace or Enter makes room`);
      }
      return;
    }
    if (graphemeLength(value) > MAX_TEXT_LENGTH
      && graphemeLength(nextText) >= MAX_TEXT_LENGTH
      && Date.now() - capAnnouncedAtRef.current > 4000) {
      capAnnouncedAtRef.current = Date.now();
      announce(`Trimmed to ${MAX_TEXT_LENGTH} characters, the stage limit`);
    }
    if (nextText.length < state.text.length && state.text.endsWith(' ')) {
      // Backspacing a trailing space removes no plant, so no new
      // pop starts. Pops already falling finish on their own.
      suppressGhostOnce();
    }
    if (nextText.trim()) setHasTyped(true);
    if (nextText.length > state.text.length) {
      setBirthStartIndex(graphemeLength(state.text));
    }
    // Backspace: the letter and recentring are instant. The
    // removed flower pops off with drops, handled by the ghost
    // effect above. A new word starting
    // from an empty stage rerolls the seed, so clearing and
    // retyping grows a fresh garden instead of a canned repeat.
    const seed = seedForNewWord(state.text, nextText, state.seed);
    // Fast backspace-retype: live growth must not clone over
    // its own collapsing ghost at a slightly different fit.
    if (nextText.length > state.text.length && seed === state.seed) {
      const live = new Set(allGrowthIds(nextText, seed));
      const dropLive = <T extends { ids: ReadonlySet<string> }>(layers: T[]) => (
        layers.filter((layer) => ![...layer.ids].some((id) => live.has(id)))
      );
      setGhosts(dropLive);
      setCosmicGhosts(dropLive);
    }
    pruneStillIds(nextText, seed);
    if (nextText.length < state.text.length && state.text.startsWith(nextText)) {
      const exposed = exposedTailIds(nextText, seed);
      if (exposed.length > 0) {
        setStillIds((current) => new Set([...current, ...exposed]));
      }
    }
    const next = { ...state, text: nextText, seed, prunedIds: seed === state.seed ? livePrunedIds(state.prunedIds, state.text, nextText, seed) : [] };
    // One undo step per typing burst. A paste is its own step
    // and never absorbs the keystrokes after it.
    const kind = editKind(state.text, nextText);
    const added = graphemeLength(nextText) - graphemeLength(state.text);
    const now = Date.now();
    lookBurstRef.current = null;
    if (kind !== 'replace' && Math.abs(added) === 1
      && shouldCoalesceEdit(editBurstRef.current, kind, now, nextText)) {
      editBurstRef.current = {
        at: now,
        startedAt: editBurstRef.current?.startedAt ?? editBurstRef.current?.at ?? now,
        kind, count: (editBurstRef.current?.count ?? 0) + 1,
      };
      setFuture([]);
      const pending = pendingStyleRef.current;
      if (pending) {
        window.clearTimeout(styleCommitTimerRef.current);
        styleCommitTimerRef.current = 0;
        pendingStyleRef.current = null;
        sliderGestureRef.current = false;
        setSliderDraft(null);
      }
      setState(pending ? { ...next, styleParams: pending } : next);
      return;
    }
    updateWithHistory(next);
    editBurstRef.current = kind !== 'replace' && Math.abs(added) === 1
      ? { at: now, startedAt: now, kind, count: 1 }
      : null;
  };

  // Blur or a mode switch mid-composition ends the session in
  // the browser, but compositionend may never fire. Commit the
  // draft and clear the flag, or ordinary typing afterwards is
  // held as a draft forever and the garden stops updating.
  const commitComposition = (): string => {
    if (compositionDraft === null) return state.text;
    const value = compositionDraft;
    composingRef.current = false;
    compositionCommitRef.current = null;
    setCompositionDraft(null);
    handleTextChange(value);
    return normaliseTextInput(value);
  };

  // Poster words update live without a history entry per keystroke.
  // Starting from empty rerolls the seed, same as typing on stage.
  const handlePosterText = (value: string) => {
    const nextText = normaliseTextInput(value);
    if (/\p{Extended_Pictographic}/u.test(value) && Date.now() - capAnnouncedAtRef.current > 4000) { capAnnouncedAtRef.current = Date.now(); announce('Letters grow here. Emoji do not'); }
    if (graphemeLength(value) > MAX_TEXT_LENGTH
      && graphemeLength(nextText) >= MAX_TEXT_LENGTH
      && Date.now() - capAnnouncedAtRef.current > 4000) {
      capAnnouncedAtRef.current = Date.now();
      announce(`${MAX_TEXT_LENGTH} characters is the limit. Backspace makes room`);
    }
    if (nextText === state.text) return;
    // One history entry per Poster editing session, so Undo
    // returns to the words before Poster edits began instead
    // of reverting past them or claiming nothing to undo.
    if (!posterEditHistoryRef.current) {
      posterEditHistoryRef.current = true;
      setHistory((current) => [...current.slice(-49), state]);
    }
    editBurstRef.current = null;
    // A word edit breaks any look-change burst, like stage
    // typing: the next palette change gets its own undo step.
    lookBurstRef.current = null;
    setFuture([]);
    setFallingRoses([]);
    setPopDrops([]);
    const seed = seedForNewWord(state.text, nextText, state.seed);
    if (nextText.length < state.text.length && state.text.startsWith(nextText)) {
      const exposed = exposedTailIds(nextText, seed);
      if (exposed.length > 0) {
        setStillIds((current) => new Set([...current, ...exposed]));
      }
    }
    setState((current) => ({ ...current, text: nextText, seed, prunedIds: seed === current.seed ? livePrunedIds(current.prunedIds, current.text, nextText, seed) : [] }));
  };

  // Retry until the lazy Poster field exists or the mode
  // changes. A fixed two-second budget lost the first letters
  // on exactly the slow connections where prefetch is skipped.
  const focusPosterWords = () => {
    const token = ++posterFocusTokenRef.current;
    const focusWords = () => {
      if (posterFocusTokenRef.current !== token) return;
      const field = document.getElementById('poster-words');
      if (field) { field.focus({ preventScroll: true }); return; }
      window.setTimeout(focusWords, 50);
    };
    window.setTimeout(focusWords, 60);
  };

  const switchMode = (next: 'type' | 'poster') => {
    if (next === mode) return;
    if (posterExporting) {
      announce('Wait for the poster export to finish, or cancel it in the Poster panel');
      return;
    }
    cancelPreloader();
    commitComposition();
    flushPendingStyle();
    noteInteraction();
    setMoreOpen(false);
    dragRef.current = null;
    setFallingRoses([]);
    setPopDrops([]);
    clearClickMotion();
    setGhosts([]);
    setCosmicGhosts([]);
    setGravityWell(null);
    // Butterflies leave with the stage and fly back in from an
    // edge on return, instead of reappearing mid-screen.
    duoRef.current = null;
    setButterflyPoses([]);
    if (next === 'type') {
      // Returning from Poster shows the complete garden at once.
      setStillIds(new Set(allGrowthIds(state.text, state.seed)));
    }
    if (next === 'poster') {
      posterEditHistoryRef.current = false;
      setSharedSync(true);
    }
    setMode(next);
    announce(next === 'poster' ? 'Poster studio open. Words, world, style, motion, palette and export are in the panel' : 'Type mode open. Type anywhere on the stage');
    // The toggle remounts in a new tree position, so focus fell
    // to body on touch. Park it on the new toggle instead of
    // reopening a dismissed keyboard or losing the SR place.
    const focusModeToggle = () => {
      document.querySelector<HTMLElement>(`[data-mode-toggle="${next}"]`)
        ?.focus({ preventScroll: true });
    };
    if (next === 'type') {
      posterFocusTokenRef.current += 1;
      // Respect a dismissed phone keyboard on return, like
      // every other route back to the stage.
      window.setTimeout(() => {
        if (window.matchMedia('(pointer: coarse)').matches
          && !viewportRef.current.keyboardOpen) focusModeToggle();
        else focusStage();
      }, 0);
    } else if (window.matchMedia('(hover: hover) and (pointer: fine)').matches
      || viewportRef.current.keyboardOpen) {
      focusPosterWords();
    } else {
      window.setTimeout(focusModeToggle, 0);
    }
  };

  // Back closes Help, then Export or Poster, before it leaves the
  // site. Forward reopens the layer it returns to. Closing a layer
  // in the UI steps back over its sentinel so no dead Back press
  // is left behind, and a busy export re-arms its sentinel with a
  // plain explanation instead of vanishing mid-save.
  const layerUrl = useCallback((layer: OverlayLayer) => {
    const poster = layer === 'poster' || mode === 'poster'
      || exportOrigin === 'poster';
    return withPosterSlug(window.location.href, poster, posterPreset);
  }, [mode, posterPreset, exportOrigin]);

  useEffect(() => {
    if (popstateSyncRef.current) {
      popstateSyncRef.current = false;
      return;
    }
    const desired = overlayLayers(mode, exportOpen, helpOpen, exportOrigin, moreOpen);
    const result = reconcileOverlayStack(
      overlayStackRef.current, desired, historyIndexRef.current,
    );
    overlayStackRef.current = result.stack;
    for (const entry of result.push) {
      window.history.pushState(
        {
          typeverseLayer: entry.layer, typeverseIndex: entry.index,
          typeverseStack: result.stack,
        },
        '', layerUrl(entry.layer),
      );
      historyIndexRef.current = entry.index;
    }
    if (result.replace) {
      window.history.replaceState(
        {
          typeverseLayer: result.replace.layer,
          typeverseIndex: result.replace.index,
          typeverseStack: result.stack,
        },
        '', layerUrl(result.replace.layer),
      );
    }
    if (result.back > 0) {
      expectedPopRef.current += result.back;
      historyIndexRef.current -= result.back;
      window.history.go(-result.back);
    }
  }, [mode, exportOpen, helpOpen, exportOrigin, moreOpen, layerUrl]);

  const switchModeRef = useRef(switchMode);
  switchModeRef.current = switchMode;
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (expectedPopRef.current > 0) {
        expectedPopRef.current -= 1;
        return;
      }
      const marker = event.state as { typeverseLayer?: OverlayLayer; typeverseIndex?: number } | null;
      const targetIndex = typeof marker?.typeverseIndex === 'number'
        ? marker.typeverseIndex : historyIndexRef.current - 1;
      const stack = overlayStackRef.current;
      const top = stack[stack.length - 1];

      // Forward into a sentinel reopens its layer.
      if (targetIndex > historyIndexRef.current && marker?.typeverseLayer) {
        const layer = marker.typeverseLayer;
        if (top?.layer === layer) { historyIndexRef.current = targetIndex; return; }
        overlayStackRef.current = [
          ...stack,
          { layer, sentinel: true, index: targetIndex },
        ];
        historyIndexRef.current = targetIndex;
        popstateSyncRef.current = true;
        if (layer === 'help') setHelpOpen(true);
        else if (layer === 'more') {
          setMoreOpen(true);
          window.setTimeout(
            () => moreButtonRef.current?.focus({ preventScroll: true }), 0,
          );
        } else if (layer === 'export') { if (stack.some((entry) => entry.layer === 'poster')) setMode('type'); setExportOpen(true); }
        else switchModeRef.current('poster');
        return;
      }

      // Back over a sentinel closes its layer. Anything else is
      // the browser leaving or returning to a plain entry.
      if (!top?.sentinel || targetIndex >= historyIndexRef.current) {
        historyIndexRef.current = targetIndex;
        return;
      }
      const busy = (top.layer === 'poster' && posterExporting)
        || (top.layer === 'export' && exportExporting);
      if (busy) {
        // Stay in the studio and re-arm the sentinel at the index
        // Back just left, so the next Back after cancelling or
        // finishing closes cleanly with no dead press between.
        const index = targetIndex + 1;
        overlayStackRef.current = [
          ...stack.slice(0, -1),
          { ...top, index },
        ];
        window.history.pushState(
          {
            typeverseLayer: top.layer, typeverseIndex: index,
            typeverseStack: overlayStackRef.current,
          },
          '', layerUrl(top.layer),
        );
        historyIndexRef.current = index;
        announce(top.layer === 'poster'
          ? 'Wait for the poster export to finish, or cancel it in the Poster panel'
          : 'Cancel the export before closing Export');
        return;
      }
      overlayStackRef.current = stack.slice(0, -1);
      historyIndexRef.current = targetIndex;
      popstateSyncRef.current = true;
      if (top.layer === 'more') {
        setMoreOpen(false);
        window.setTimeout(
          () => moreButtonRef.current?.focus({ preventScroll: true }), 0,
        );
      } else if (top.layer === 'help') {
        setHelpOpen(false);
        window.setTimeout(
          () => (helpReturnFocusRef.current ?? moreButtonRef.current)?.focus({ preventScroll: true }), 0,
        );
      } else if (top.layer === 'export') {
        setExportOpen(false);
        if (stack.some((entry) => entry.layer === 'poster')) {
          switchModeRef.current('poster');
          return;
        }
        window.setTimeout(() => {
          const trigger = exportReturnFocusRef.current;
          if (trigger?.matches(':focus-visible') || document.activeElement === document.body) {
            (trigger ?? inputRef.current)?.focus({ preventScroll: true });
          } else {
            inputRef.current?.focus({ preventScroll: true });
          }
        }, 0);
      } else {
        switchModeRef.current('type');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [announce, exportExporting, layerUrl, posterExporting]);

  const clearGarden = () => {
    if (!state.text) { announce('Nothing to clear yet. Type a word first'); return; }
    // Enter: letters clear instantly to the centred caret while
    // every flower pops off with drops and falls away. The
    // butterflies fly out through the edges on their own.
    suppressGhostOnce();
    posterEditHistoryRef.current = false;
    dragRef.current = null;
    setGhosts([]);
    setCosmicGhosts([]);
    if (!reducedMotion && isCosmic && cosmicScene) {
      burstStardust(cosmicScene, cosmicScene.systems.map((system) => system.id), fit, 6);
    }
    if (!reducedMotion && !isCosmic && scene) {
      detachRoses(
        scene,
        scene.plants.filter((plant) => !prunedSet.has(plant.id)).map((plant) => plant.id),
        fit,
      );
    }
    setCaretDim(false);
    pruneStillIds('', state.seed);
    updateWithHistory({ ...state, text: '', prunedIds: [] });
    announce('Cleared. Undo brings your words back');
    // Clearing from the More menu used to drop focus to the
    // body. Park on the More button when the phone keyboard
    // was dismissed, so Clear does not pop it back up.
    if (mode === 'type') {
      if (window.matchMedia?.('(pointer: coarse)').matches
        && !viewportRef.current.keyboardOpen) {
        moreButtonRef.current?.focus({ preventScroll: true });
      } else focusStage(false, true);
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // IME composition owns Enter and Backspace until it commits,
    // including held drafts with no isComposing flag.
    if (isComposingEvent(event.nativeEvent)
      || composingRef.current || compositionDraft !== null) return;
    if (event.key === 'Backspace' || event.key === 'Delete') {
      // Native deletion works in UTF-16 units and can leave a
      // lone surrogate behind for astral letters.
      event.preventDefault();
      if (preloaderActiveRef.current) { cancelPreloader(); return; }
      const { selectionStart, selectionEnd } = event.currentTarget;
      if (selectionStart !== null && selectionEnd !== null
        && selectionStart !== selectionEnd) {
        // Ctrl+A then Backspace or Delete clears the selection,
        // not one letter. Offsets are UTF-16, matching the
        // input value.
        handleTextChange(
          state.text.slice(0, selectionStart) + state.text.slice(selectionEnd),
        );
        return;
      }
      if (event.key === 'Delete') return;
      if (event.ctrlKey || event.metaKey || event.altKey) {
        handleTextChange(deleteLastWord(state.text));
        return;
      }
      handleTextChange(removeLastCodePoint(state.text));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (preloaderActiveRef.current) {
        cancelPreloader();
        return;
      }
      clearGarden();
      return;
    }
    // The stage caret always sits at the end: typing appends.
    // Arrow and Home keys used to drift the hidden caret into
    // the middle, so the next letter planted mid-word while
    // Backspace still removed from the end.
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
      'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
      event.preventDefault();
    }
  };

  const regrow = () => {
    cancelPreloader();
    if (!state.text.trim()) {
      announce('Add a word first, then regrow its arrangement');
      if (mode === 'type') focusStage();
      return;
    }
    noteInteraction();
    posterEditHistoryRef.current = false;
    dragRef.current = null;
    suppressGhostOnce();
    setGhosts([]);
    setCosmicGhosts([]);
    setFallingRoses([]);
    setPopDrops([]);
    clearClickMotion();
    setBirthStartIndex(0);
    const seed = Math.floor(Math.random() * 0xffffffff) >>> 0;
    pruneStillIds(state.text, seed);
    updateWithHistory({ ...state, seed, prunedIds: [] });
    announce(isCosmic ? 'New Cosmic arrangement grown' : 'New Bloom arrangement grown');
    if (mode === 'type') focusStage();
  };

  const changeBackground = (background: BackgroundId) => {
    cancelPreloader();
    posterEditHistoryRef.current = false;
    if (background === state.background) {
      // Clicking the signature dot pins it as an explicit
      // choice, so a world switch keeps it.
      if (!state.backgroundChosen) {
        noteInteraction();
        updateWithHistory({ ...state, backgroundChosen: true }, 'background');
        announce(`${BACKGROUNDS[background].label} palette pinned`);
      }
      if (mode === 'type') focusStage();
      return;
    }
    // Palette switches instantly, garden preserved, like the
    // reference. The preloader only ever runs once, on load.
    noteInteraction();
    updateWithHistory({ ...state, background, backgroundChosen: true }, 'background');
    announce(`${BACKGROUNDS[background].label} palette selected`);
    if (mode === 'type') { focusStage(); window.setTimeout(focusStage, 0); }
  };

  const changeBackgroundMode = (backgroundMode: BackgroundMode) => {
    cancelPreloader();
    posterEditHistoryRef.current = false;
    if (backgroundMode === state.backgroundMode) {
      if (mode === 'type') focusStage();
      return;
    }
    // Palette colour stays the base theme either way. Minimal
    // removes the signature motifs; Themed tints them by palette.
    noteInteraction();
    updateWithHistory({ ...state, backgroundMode }, 'background-mode');
    announce(backgroundMode === 'minimal'
      ? `Minimal background, flat ${theme.label}`
      : `Themed background, ${isCosmic ? 'Cosmic sky' : 'Bloom garden'} in ${theme.label}`);
    if (mode === 'type') { focusStage(); window.setTimeout(focusStage, 0); }
  };

  const changeStyle = (next: StyleMode) => {
    cancelPreloader();
    posterEditHistoryRef.current = false;
    if (next === styleMode) {
      if (mode === 'type') focusStage();
      return;
    }
    noteInteraction();
    // Complete garden, instant crossfade: existing growth is marked
    // still so nothing replays, and shed roses never carry over.
    setStillIds(new Set(allGrowthIds(state.text, state.seed)));
    setFallingRoses([]);
    setPopDrops([]);
    setGhosts([]);
    setCosmicGhosts([]);
    cancelPendingStyle();
    updateWithHistory({ ...state, styleMode: next }, 'style');
    announce(`${STYLE_LABELS[next]} style selected${next === 'original' ? '' : '. Adjust its slider under the style choices'}`);
    if (mode === 'type') { focusStage(); window.setTimeout(focusStage, 0); }
  };

  const typefaceRequestRef = useRef(0);
  const changeTypeface = (next: TypefaceId) => {
    cancelPreloader();
    posterEditHistoryRef.current = false;
    if (next === state.typeface) {
      if (mode === 'type') focusStage();
      return;
    }
    noteInteraction();
    registerTypeface(next);
    const request = typefaceRequestRef.current + 1;
    typefaceRequestRef.current = request;
    const apply = () => {
      if (typefaceRequestRef.current !== request) return;
      setStillIds(new Set(allGrowthIds(state.text, state.seed)));
      updateWithHistory({ ...state, typeface: next }, 'typeface');
      announce(`${TYPEFACES[next].label} typeface selected`);
      if (mode === 'type') { focusStage(); window.setTimeout(focusStage, 0); }
    };
    // Apply only once the real face is in, so the word never
    // renders in a fallback serif and jumps on swap. A slow
    // or failed load still applies after a short wait, with
    // the advance table holding proportions meanwhile.
    const face = TYPEFACES[next];
    const loaded = document.fonts?.load(`${face.weight} 220px "${face.family}"`)
      .catch(() => []) ?? Promise.resolve([]);
    const waited = new Promise((resolve) => { window.setTimeout(resolve, 900); });
    void Promise.race([loaded, waited]).then(apply);
  };

  const handleStyleParamsChange = (next: StyleParams, immediate = false) => {
    cancelPreloader();
    noteInteraction();
    posterEditHistoryRef.current = false;
    if (immediate) {
      cancelPendingStyle();
      if (next.spx === styleParams.spx && next.crw === styleParams.crw) return;
      updateWithHistory({ ...state, styleParams: next });
      return;
    }
    // One undo step per slider gesture, however many input
    // events the drag or arrow keys produced.
    if (!sliderGestureRef.current) {
      sliderGestureRef.current = true;
      lookBurstRef.current = null;
      pushHistory(currentSnapshot());
    }
    // A pause ends the gesture even while the slider keeps
    // focus, so the next drag is its own undo step.
    window.clearTimeout(sliderGestureTimerRef.current);
    sliderGestureTimerRef.current = window.setTimeout(() => {
      sliderGestureRef.current = false;
    }, 700);
    setStyleParams(next);
  };

  const endStyleGesture = () => {
    window.clearTimeout(sliderGestureTimerRef.current);
    sliderGestureRef.current = false;
  };

  const changeWorld = (world: WorldId) => {
    cancelPreloader();
    if (world === state.world) {
      if (mode === 'type') focusStage();
      return;
    }
    // A drag never survives into another world, where the same
    // pointer would be reinterpreted as scissors or gravity.
    dragRef.current = null;
    posterEditHistoryRef.current = false;
    // Stale per-world scenes must not un-grow on return.
    previousSceneRef.current = null;
    previousCosmicRef.current = null;
    previousBirthTextRef.current = null;
    // Each world offers its own pleasant palette set. An
    // explicit palette survives only when the other world
    // offers it too; otherwise the switch lands on signature.
    noteInteraction();
    setStillIds(new Set(allGrowthIds(state.text, state.seed)));
    setGhosts([]);
    setCosmicGhosts([]);
    setGravityWell(null);
    setFallingRoses([]);
    setPopDrops([]);
    clearClickMotion();
    duoRef.current = null;
    setButterflyPoses([]);
    const nextBackground = backgroundForWorldSwitch(
      state.background, world, state.backgroundChosen,
    );
    updateWithHistory({ ...state, world, background: nextBackground }, 'world');
    announce(`${world === 'cosmic' ? 'Cosmic world selected. Drag to bend gravity' : 'Bloom world selected. Drag across stems to prune'}${nextBackground !== state.background ? `. ${BACKGROUNDS[nextBackground].label} palette` : ''}`);
    if (mode === 'type') { focusStage(); window.setTimeout(focusStage, 0); }
  };

  const share = async (overrideStyleParams?: StyleParams) => {
    if (shareBusyRef.current) return;
    cancelPreloader();
    const shareText = commitComposition();
    if (!shareText.trim()) {
      announce(isCosmic ? 'Add a word first, then share the system' : 'Add a word first, then share the garden');
      if (mode === 'poster') {
        document.getElementById('poster-words')?.focus({ preventScroll: true });
      } else focusStage();
      return;
    }
    shareBusyRef.current = true;
    setShareBusy(true);
    // Snapshot before touching the address bar: cancelling the
    // native sheet must leave the URL exactly as it was.
    const preShareUrl = window.location.href;
    const preShareSync = sharedSync;
    setSharedSync(true);
    const effectiveStyleParams = overrideStyleParams ?? flushPendingStyle();
    // Committing a first composed word can reroll the seed.
    // Share the seed that lands on stage, not the pre-commit one.
    const shareSeed = seedForNewWord(state.text, shareText, state.seed);
    const url = encodeSharedState(
      { text: shareText, background: state.background, backgroundChosen: state.backgroundChosen, backgroundMode: state.backgroundMode, seed: shareSeed, style: styleMode, styleParams: effectiveStyleParams, prunedIds: shareSeed === state.seed ? state.prunedIds : [], world: state.world, mode, posterPreset, typeface: state.typeface },
      window.location.href,
    );
    window.history.replaceState(window.history.state, '', url);
    // Native share sheet on touch devices, where it is the
    // expected route. Desktop keeps the faster copy-link flow.
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    if (coarsePointer && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Typeverse',
          text: mode === 'poster'
            ? `Poster for “${shareText}” in Typeverse`
            : isCosmic
              ? `Orbiting “${shareText}” in Typeverse Cosmic`
              : `Growing “${shareText}” in Typeverse Bloom`,
          url,
        });
        announce('Shared from the share sheet');
        setShareDone('shared');
        window.clearTimeout(shareDoneTimerRef.current);
        shareDoneTimerRef.current = window.setTimeout(() => setShareDone(''), 1800);
        shareBusyRef.current = false; setShareBusy(false);
        if (mode === 'type') focusStage();
        return;
      } catch (error) {
        // Cancelling the sheet is a choice, not an error, and
        // must not fall through to a surprise clipboard copy.
        if (error instanceof DOMException && error.name === 'AbortError') {
          window.history.replaceState(window.history.state, '', preShareUrl);
          setSharedSync(preShareSync);
          announce('Share cancelled. Nothing was copied');
          shareBusyRef.current = false; setShareBusy(false);
          if (mode === 'type') focusStage();
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      announce(mode === 'poster' ? 'Poster link copied' : isCosmic ? 'System link copied' : 'Garden link copied');
      setShareDone('copied');
      window.clearTimeout(shareDoneTimerRef.current);
      shareDoneTimerRef.current = window.setTimeout(() => setShareDone(''), 1800);
    } catch {
      announce('Copy was blocked. The share link is ready in the address bar');
    } finally {
      shareBusyRef.current = false; setShareBusy(false);
    }
    if (mode === 'type') focusStage();
  };

  const toScenePoint = (clientX: number, clientY: number): Point | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const viewX = viewBox.x + ((clientX - rect.left) / rect.width) * viewBox.width;
    const viewY = viewBox.y + ((clientY - rect.top) / rect.height) * viewBox.height;
    return { x: (viewX - fit.tx) / fit.scale, y: (viewY - fit.ty) / fit.scale };
  };

  function clearClickMotion() {
    setClickBursts([]);
    setTappedPlant(null);
    setTappedSystem(null);
    setCometSummoned(false);
    window.clearTimeout(cometSummonTimerRef.current);
    cometSummonTimerRef.current = 0;
  }

  function visitorSummonBlocker(): string | null {
    if (reducedMotion) return 'Reduced motion is on, so visitors stay still';
    if (!state.text.trim()) return isCosmic
      ? 'Add a word first, then call the comet visitor'
      : 'Add a word first, then call the butterfly visitor';
    if (!isCosmic && !scene?.butterfly) return 'Grow a rose first, then call the visitor';
    return null;
  }

  function summonVisitor(source: 'button' | 'tap' | 'keyboard' | 'word'): boolean {
    if (mode !== 'type' || exportOpen) return false;
    cancelPreloader();
    const blocker = visitorSummonBlocker();
    if (blocker) {
      if (source !== 'tap') announce(blocker);
      return false;
    }
    // Spam clicks restart nothing: a visitor already crossing
    // finishes its crossing, and the toast fires once.
    const alreadyVisiting = isCosmic ? cometSummoned
      : butterflyVisitorActive(duoRef.current);
    if (alreadyVisiting && Date.now() - lastVisitorSummonRef.current < 9000) {
      if (source !== 'tap') announce(isCosmic
        ? 'The comet is already crossing' : 'The butterfly visitor is already here');
      return false;
    }
    noteInteraction();
    lastVisitorSummonRef.current = Date.now();
    if (isCosmic) {
      window.clearTimeout(cometSummonTimerRef.current);
      setCometSummoned(true);
      setCometKey((current) => current + 1);
      cometSummonTimerRef.current = window.setTimeout(() => {
        setCometSummoned(false);
        setCometKey((current) => current + 1);
      }, motionDuration(4700, COSMIC_MOTION.cometSpeed));
      if (source !== 'tap') announce('Comet visitor called. Watch it cross the stage');
      return true;
    }
    if (!duoRef.current) {
      duoRef.current = initialButterflyDuo(
        perchesRef.current, boundsRef.current, state.seed % 97,
      );
    }
    duoRef.current = summonButterflyVisitor(
      duoRef.current, perchesRef.current, boundsRef.current,
    );
    setButterflyPoses(duoPoses(duoRef.current));
    if (source !== 'tap') announce('Butterfly visitor called. It flies in from the edge');
    return true;
  }

  // Typing a visitor word exactly calls the visitor. Shared
  // links start with previous text set, so they never trigger.
  useEffect(() => {
    const previous = previousTextRef.current;
    previousTextRef.current = state.text;
    if (mode !== 'type' || preloader || exportOpen) return;
    if (!isVisitorWord(state.text) || isVisitorWord(previous)) return;
    if (Date.now() - lastVisitorSummonRef.current < 4000) return;
    summonVisitor('word');
    // summonVisitor reads current state; text change is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.text, mode, preloader, exportOpen]);

  function addClickBurst(burst: Omit<ClickBurst, 'id'>) {
    clickBurstIdRef.current += 1;
    const id = clickBurstIdRef.current;
    setClickBursts((current) => [
      ...current.slice(-(clickBurstLimit(qualityTier) - 1)),
      { ...burst, id },
    ]);
    window.setTimeout(() => {
      setClickBursts((current) => current.filter((item) => item.id !== id));
    }, 920);
  }

  /** A tap is play, never an edit. Bloom pops the nearest rose
   * and calls the butterfly visitor; Cosmic pulses the nearest
   * body, ripples its orbit and calls the comet. Drag still owns
   * pruning and gravity, and typing focus is restored by caller. */
  function handleStageTap(clientX: number, clientY: number) {
    if (reducedMotion || preloader || mode !== 'type' || exportOpen) return;
    const point = toScenePoint(clientX, clientY);
    if (!point) return;
    const fitArg = { scale: fit.scale, tx: fit.tx, ty: fit.ty };
    tapNonceRef.current += 1;
    const nonce = tapNonceRef.current;
    if (isCosmic) {
      const controls = COSMIC_MOTION;
      const target = cosmicScene ? nearestCosmicTap(cosmicScene, point) : null;
      if (controls.tapPulse > 0) {
        addClickBurst({
          world: 'cosmic',
          x: target?.x ?? point.x,
          y: target?.y ?? point.y,
          radius: target?.radius ?? 54,
          energy: controls.tapPulse / 100,
          fit: fitArg,
        });
        if (target) {
          setTappedSystem({ id: target.systemId, nonce });
          window.setTimeout(() => {
            setTappedSystem((current) => (current?.nonce === nonce ? null : current));
          }, 780);
          spawnDrops(makePopDrops(
            target.x, target.y, clickDropCount(qualityTier), Math.random, fitArg,
            0.82 * controls.tapPulse / 100, controls.tapPulse / 100,
          ));
        }
      }
      if (target && visitorSummonReady(
        lastVisitorSummonRef.current, Date.now(), cometSummoned,
      )) {
        summonVisitor('tap');
      }
      return;
    }
    const controls = BLOOM_MOTION;
    const target = scene ? nearestBloomTap(scene, prunedSet, point) : null;
    if (controls.tapBloom > 0) {
      addClickBurst({
        world: 'bloom',
        x: target?.x ?? point.x,
        y: target?.y ?? point.y,
        radius: target?.radius ?? 54,
        energy: controls.tapBloom / 100,
        fit: fitArg,
      });
      if (target) {
        setTappedPlant({ id: target.plantId, nonce });
        window.setTimeout(() => {
          setTappedPlant((current) => (current?.nonce === nonce ? null : current));
        }, 780);
        spawnDrops(makePopDrops(
          target.x, target.y, clickDropCount(qualityTier), Math.random, fitArg,
          0.9 * controls.tapBloom / 100, controls.tapBloom / 100,
        ));
      }
    }
    if (target && visitorSummonReady(
      lastVisitorSummonRef.current, Date.now(),
      butterflyVisitorActive(duoRef.current),
    )) {
      summonVisitor('tap');
    }
  }

  const pruneAt = (point: Point, pointerType = 'mouse') => {
    if (preloader || !scene || mode !== 'type' || exportOpen || helpOpen) return;
    // Pointer capture extrapolates beyond the stage. Samples
    // outside the stage, under chrome or off-screen, never
    // snip. The point is scene space (baseline y=0), so the
    // guard uses scene bounds, not viewport pixels.
    if (!prunePointInBounds(point, boundsRef.current, 40 / fit.scale)) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Scissors snip only the plant whose stem is actually crossed:
    // stem polylines only, tight mouse tolerance and a wider
    // finger tolerance, no flower, leaf or
    // bud radius allowances. One snip per crossing, with a short
    // cooldown so one drag cannot strip the whole garden.
    if (Date.now() - lastSnipAtRef.current < 90) return;
    const threshold = pruneTolerancePx(pointerType) / (fit.scale * (rect.width / viewBox.width));
    let bestId: string | null = null;
    let bestScore = threshold;

    for (const plant of scene.plants) {
      if (prunedSet.has(plant.id)) continue;
      const score = Math.min(
        ...plant.hitPolylines.map((line) => distanceToPolyline(point, line)),
      );
      if (score < bestScore) {
        bestScore = score;
        bestId = plant.id;
      }
    }
    for (const runner of scene.runners) {
      if (prunedSet.has(runner.id)) continue;
      const score = distanceToPolyline(point, runner.hitPoints);
      if (score < bestScore) {
        bestScore = score;
        bestId = runner.id;
      }
    }
    for (const link of scene.links) {
      if (prunedSet.has(link.id)) continue;
      const score = distanceToPolyline(point, link.hitPoints);
      if (score < bestScore) {
        bestScore = score;
        bestId = link.id;
      }
    }
    for (const tail of scene.tails) {
      if (prunedSet.has(tail.id)) continue;
      const score = distanceToPolyline(point, tail.hitPoints);
      if (score < bestScore) {
        bestScore = score;
        bestId = tail.id;
      }
    }
    if (!bestId) return;
    lastSnipAtRef.current = Date.now();
    noteInteraction();
    const cutId = bestId;
    // The cut flower pops off with drops where it was cut.
    if (!reducedMotion) {
      addGhost(scene, [cutId], fit);
      detachRoses(scene, [cutId], fit);
    }
    if (dragRef.current && !dragRef.current.historyPushed) {
      editBurstRef.current = null;
      pushHistory(currentSnapshot());
      dragRef.current.historyPushed = true;
    }
    // Cut growth leaves the live garden the moment the scissors
    // path crosses its stem, mid-drag, flower popping off with
    // drops while the stem un-grows in the ghost layer.
    setState((current) => ({
      ...current,
      prunedIds: [...new Set([...current.prunedIds, cutId])],
    }));
  };

  /** Keyboard pruning: Alt+X snips the last unpruned stem, so
   * pruning is not pointer-only. Undo restores it, exactly
   * like a drag snip. */
  const pruneOneStem = () => {
    if (mode !== 'type' || exportOpen) return;
    cancelPreloader();
    if (isCosmic) {
      announce('Pruning is a Bloom action. Switch to Bloom to snip stems');
      return;
    }
    const candidates = (scene?.plants ?? []).filter(
      (plant) => !prunedSet.has(plant.id),
    );
    const plant = [...candidates].reverse().find((item) => item.flower)
      ?? candidates[candidates.length - 1];
    if (!plant || !scene) {
      announce('Nothing left to prune. Undo or regrow brings stems back');
      return;
    }
    noteInteraction();
    if (!reducedMotion) {
      addGhost(scene, [plant.id], fit);
      detachRoses(scene, [plant.id], fit);
    }
    editBurstRef.current = null;
    pushHistory(currentSnapshot());
    setState((current) => ({
      ...current,
      prunedIds: [...new Set([...current.prunedIds, plant.id])],
    }));
    announce('Stem pruned. Undo restores it');
  };

  const queueGravityWell = (point: Point) => {
    pendingGravityRef.current = point;
    if (gravityRafRef.current) return;
    const paint = () => {
      gravityRafRef.current = 0;
      const wait = qualityRef.current.frameIntervalMs
        - (performance.now() - lastGravityPaintRef.current);
      if (wait > 0) {
        gravityRafRef.current = window.setTimeout(paint, wait);
        return;
      }
      lastGravityPaintRef.current = performance.now();
      if (pendingGravityRef.current) setGravityWell(pendingGravityRef.current);
    };
    gravityRafRef.current = requestAnimationFrame(paint);
  };
  const clearGravityWell = () => {
    pendingGravityRef.current = null;
    cancelAnimationFrame(gravityRafRef.current);
    window.clearTimeout(gravityRafRef.current);
    gravityRafRef.current = 0;
    setGravityWell(null);
  };

  const onStagePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (Date.now() - moreDismissAtRef.current < 100) return;
    // A second finger means pinch, not play. Cancel the active
    // drag so zooming never prunes or bends the artwork.
    if (dragRef.current && event.pointerId !== dragRef.current.pointerId) {
      pinchAtRef.current = Date.now();
      dragRef.current = null;
      clearGravityWell();
      return;
    }
    // Only the primary button plays. A right- or middle-button
    // drag must not prune or bend gravity.
    if (!event.isPrimary || event.button !== 0 || dragRef.current) return;
    if ((event.target as HTMLElement).closest(
      'button, input, a, .chrome-top, .background-controls, .hint-full, .hint-compact, .more-menu',
    )) return;
    noteInteraction();
    dragRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      pruning: false,
      historyPushed: false,
      inputWasActive: document.activeElement === inputRef.current
        || viewportRef.current.keyboardOpen,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onStagePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // A missed pointer-up must not turn hover into pruning.
    if (event.buttons === 0) {
      dragRef.current = null;
      clearGravityWell();
      return;
    }
    if (exportOpen || helpOpen) {
      dragRef.current = null;
      clearGravityWell();
      return;
    }
    const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (distance > tapSlopPx(drag.pointerType)) drag.pruning = true;
    if (!drag.pruning) return;
    if (isCosmic) {
      // Drag is a gravity well, not scissors: systems lean toward
      // the pointer and spring back on release.
      const point = toScenePoint(event.clientX, event.clientY);
      if (point) queueGravityWell(point);
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      return;
    }
    // Sample along the drag segment so fast strokes cannot skip stems.
    const segment = Math.hypot(event.clientX - drag.lastX, event.clientY - drag.lastY);
    const steps = Math.min(48, Math.max(1, Math.ceil(segment / 10)));
    for (let i = 1; i <= steps; i += 1) {
      const point = toScenePoint(
        drag.lastX + ((event.clientX - drag.lastX) * i) / steps,
        drag.lastY + ((event.clientY - drag.lastY) * i) / steps,
      );
      if (point) pruneAt(point, drag.pointerType);
    }
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
  };

  const onStagePointerUp = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    // Pinch end re-stamps (no drag survives a pinch): the synthetic
    // click after a long pinch must not reopen a dismissed keyboard.
    if (!drag && Date.now() - pinchAtRef.current < 10000) pinchAtRef.current = Date.now();
    dragRef.current = null;
    clearGravityWell();
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.pruning) lastPruneAtRef.current = Date.now();
    if (preloader) {
      // A tap skips the preloader and lands ready to type.
      cancelPreloader();
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (!drag.pruning) {
      // A tap plays with the artwork, then focuses the hidden
      // input so typing and the mobile keyboard stay ready.
      handleStageTap(event.clientX, event.clientY);
      inputRef.current?.focus({ preventScroll: true });
    } else if (drag.inputWasActive) {
      // A drag must not close a keyboard that was open before
      // it. A dismissed keyboard stays dismissed.
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  // Focus lands on click, not pointerup: the click that follows a tap
  // would otherwise reset focus to the body and close the keyboard.
  const onStageClick = (event: React.MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (Date.now() - moreDismissAtRef.current < 600) return;
    if ((event.target as HTMLElement).closest('button, input, a')) return;
    if (Date.now() - lastPruneAtRef.current < 350) return;
    if (Date.now() - pinchAtRef.current < 400) return;
    inputRef.current?.focus({ preventScroll: true });
  };

  const chromeVisible = !preloader || preloader.chromeVisible;
  const chromeClass = chromePop ? ' chrome-pop' : '';

  // Chrome stays in the selected palette, readable on light and
  // dark stages and over each world's minimal signature backdrop.
  const cssVars = {
    '--page-bg': theme.page,
    '--ui-border': theme.uiBorder,
    '--ui-text': theme.uiText,
    '--ui-muted': theme.muted,
    '--selected-bg': theme.text,
    '--selected-fg': theme.page,
    '--app-height': `${viewport.height}px`,
    '--visual-offset-top': `${viewport.offsetTop}px`,
    '--dock-height': `${dockHeight}px`,
    colorScheme: isLightColour(theme.page) ? 'light' : 'dark',
  } as React.CSSProperties;

  const modeToggle = (
    <div className="segmented mode-toggle" role="group" aria-label="Mode">
      <button
        type="button"
        data-mode-toggle="type"
        aria-pressed={mode === 'type'}
        className={mode === 'type' ? 'selected' : undefined}
        title={posterExporting ? 'Finish or cancel the poster export before leaving Poster' : 'Type on the stage and grow the garden (Alt+P)'}
        disabled={posterExporting && mode === 'poster'}
        onClick={() => switchMode('type')}
      >
        Type
      </button>
      <button
        type="button"
        data-mode-toggle="poster"
        aria-pressed={mode === 'poster'}
        className={mode === 'poster' ? 'selected' : undefined}
        title="Poster studio: words, world, style, motion, palette and export (Alt+P)"
        onMouseEnter={() => { void loadPoster(true).catch(() => {}); }}
        onFocus={() => { void loadPoster(true).catch(() => {}); }}
        onClick={() => switchMode('poster')}
      >
        Poster
      </button>
    </div>
  );

  // The active style slider is its own module: beside the style
  // glyphs on desktop, a full-width row on phones. It never
  // replaces or hides the world toggle.
  const activeSlider = sliderForStyle(styleMode);
  const styleSlider = activeSlider ? (() => {
    const value = sliderDraft ?? styleParams[activeSlider.key];
    const inputValue = sliderInputValue(activeSlider, value);
    const fill = ((inputValue - activeSlider.min) / (activeSlider.max - activeSlider.min)) * 100;
    return (
      <div className="style-slider"
        onPointerDown={() => {
          sliderKeyboardRef.current = viewportRef.current.keyboardOpen
            || document.activeElement === inputRef.current;
        }}
        onPointerUp={() => {
          if (sliderKeyboardRef.current) inputRef.current?.focus({ preventScroll: true });
          sliderKeyboardRef.current = false;
        }}
        onPointerCancel={() => {
          if (sliderKeyboardRef.current) inputRef.current?.focus({ preventScroll: true });
          sliderKeyboardRef.current = false;
        }}>
        <span>{activeSlider.label}</span>
        <input
          type="range"
          data-style-param={activeSlider.key}
          aria-label={activeSlider.ariaLabel}
          aria-valuetext={activeSlider.format(value)}
          title={activeSlider.ariaLabel}
          min={activeSlider.min}
          max={activeSlider.max}
          step={activeSlider.step}
          value={inputValue}
          style={{ '--slider-fill': `${fill}%` } as React.CSSProperties}
          onChange={(event) => {
            const nextValue = sliderParamValue(activeSlider, Number.parseFloat(event.target.value));
            if (!sliderGestureRef.current) {
              sliderGestureRef.current = true;
              editBurstRef.current = null;
              pushHistory(currentSnapshot());
            }
            window.clearTimeout(sliderGestureTimerRef.current);
            sliderGestureTimerRef.current = window.setTimeout(() => {
              sliderGestureRef.current = false;
            }, 700);
            setSliderDraft(nextValue);
            pendingStyleRef.current = clampStyleParams({
              ...(pendingStyleRef.current ?? styleParams),
              [activeSlider.key]: nextValue,
            });
            if (!styleCommitTimerRef.current) {
              styleCommitTimerRef.current = window.setTimeout(() => {
                styleCommitTimerRef.current = 0;
                if (pendingStyleRef.current) setStyleParams(pendingStyleRef.current);
                pendingStyleRef.current = null;
              }, Math.max(16, quality.frameIntervalMs));
            }
          }}
          onBlur={() => {
            window.clearTimeout(sliderGestureTimerRef.current);
            window.clearTimeout(styleCommitTimerRef.current);
            styleCommitTimerRef.current = 0;
            if (pendingStyleRef.current) setStyleParams(pendingStyleRef.current);
            pendingStyleRef.current = null;
            sliderGestureRef.current = false;
            setSliderDraft(null);
          }}
        />
        <output aria-hidden="true">{activeSlider.format(value)}</output>
        <button type="button" className="slider-reset" title={`Reset ${activeSlider.label.toLowerCase()} to its default`} aria-label={`Reset ${activeSlider.label.toLowerCase()} slider`} onClick={(event) => { event.preventDefault(); const defaults = clampStyleParams({}); handleStyleParamsChange({ ...styleParams, [activeSlider.key]: defaults[activeSlider.key] }, true); announce(`${activeSlider.label} reset to ${activeSlider.format(defaults[activeSlider.key])}`); if (viewportRef.current.keyboardOpen) inputRef.current?.focus({ preventScroll: true }); }}><span aria-hidden="true">↺</span></button>
      </div>
    );
  })() : null;

  return (
    <main className={mode === 'poster' ? 'app app-poster' : 'app'} style={cssVars} data-quality={qualityTier} data-paused={documentPaused || exportOpen || helpOpen || undefined} data-keyboard-open={viewport.keyboardOpen || undefined}>
      <h1 className="sr-only">Typeverse: type a word and watch {isCosmic ? 'Cosmic' : 'Bloom'} grow around it</h1>
      {mode === 'poster' ? (
        <>
          <div className="poster-toggle-wrap" inert={helpOpen || undefined}>{modeToggle}</div>
          <ChunkBoundary resetKey={posterAttempt} fallback={(
            <div className="panel-loading" role="alert">
              <span>Poster studio did not load.</span>
              <button type="button" onClick={() => { setPosterAttempt((n) => n + 1); if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) focusPosterWords(); }}>Retry</button>
              <button type="button" onClick={() => switchMode('type')}>Back to Type</button>
            </div>
          )}>
          <Suspense fallback={(
            <div className="panel-loading" role="status">
              <span>Loading poster studio</span>
              <button type="button" onClick={() => { window.__typeverseChunkCancelledAt = Date.now(); switchMode('type'); }}>Cancel</button>
            </div>
          )}>
          <PosterLazy
            text={state.text}
            seed={state.seed}
            background={state.background}
            backgroundMode={state.backgroundMode}
            onBackgroundModeChange={changeBackgroundMode}
            reducedMotion={reducedMotion}
            glyphVersion={glyphVersion}
            styleMode={styleMode}
            styleParams={styleParams}
            typeface={state.typeface}
            onTypefaceChange={changeTypeface}
            onTextChange={handlePosterText}
            onRegrow={regrow}
            onBackgroundChange={changeBackground}
            onWorldChange={changeWorld}
            onStyleChange={changeStyle}
            onStyleParamsChange={(next) => handleStyleParamsChange(next)}
            onStyleParamsReset={(next) => handleStyleParamsChange(next, true)}
            onStyleGestureEnd={endStyleGesture}
            pendingStyleRef={pendingStyleRef}
            onStyleGestureStart={() => {
              if (!sliderGestureRef.current) {
                sliderGestureRef.current = true;
                editBurstRef.current = null;
                pushHistory(currentSnapshot());
              }
              window.clearTimeout(sliderGestureTimerRef.current);
              sliderGestureTimerRef.current = window.setTimeout(() => {
                sliderGestureRef.current = false;
              }, 700);
            }}
            presetId={posterPreset}
            onPresetChange={changePosterPreset}
            onShare={share}
            shareBusy={shareBusy}
            shareDone={shareDone}
            onUndo={undo}
            onClear={clearGarden}
            canUndo={history.length > 0}
            onExportingChange={setPosterExporting}
            announce={announce}
            prunedIds={state.prunedIds}
            world={state.world}
            quality={quality}
            fullQuality={fullQualityExport}
            onFullQualityChange={setFullQualityExport}
            inert={helpOpen}
          />
          </Suspense></ChunkBoundary>
        </>
      ) : (
      <section
        ref={stageRef}
        className="stage"
        inert={helpOpen || exportOpen || undefined}
        data-style-mode={styleMode}
        data-world={state.world}
        data-background-mode={state.backgroundMode}
        data-preloader={preloader ? preloader.phase : 'done'}
        aria-label={isCosmic
          ? 'Typeverse Cosmic stage. Type to orbit planets, tap a planet to pulse it, drag to bend gravity.'
          : 'Typeverse Bloom stage. Type to grow flowers, tap a rose to pop it, drag to prune.'}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onClick={onStageClick}
        onContextMenu={(event) => {
          // Long-press prune drags must not raise the Android menu.
          if (!(event.target as HTMLElement).closest('button, input, a')) event.preventDefault();
        }}
        onLostPointerCapture={() => {
          dragRef.current = null;
          clearGravityWell();
        }}
        onPointerCancel={(event) => {
          if (dragRef.current?.pointerId !== event.pointerId) return;
          if (dragRef.current.pruning) lastPruneAtRef.current = Date.now();
          const wasFocused = dragRef.current.inputWasActive;
          dragRef.current = null;
          clearGravityWell();
          // A system gesture must not close an open keyboard.
          if (wasFocused) focusStage();
        }}
      >
        <ChunkBoundary resetKey={worldAttempt} fallback={(
          <div className="panel-loading stage-chunk-error" role="alert">
            <span>{isCosmic ? 'Cosmic' : 'Bloom'} did not load. Your words are still here.</span>
            <button type="button" onClick={() => setWorldAttempt((n) => n + 1)}>Retry</button>
          </div>
        )}>
        <Suspense fallback={<div className="stage-loading" aria-hidden="true" />}>
        {isCosmic && cosmicScene ? (
        <CosmicLazy
          scene={cosmicScene}
          theme={theme}
          backgroundMode={state.backgroundMode}
          stillIds={stillIds}
          ghosts={cosmicGhosts}
          displayText={displayText}
          viewBox={viewBox}
          fit={fit}
          exportFit={exportFit}
          caretStill={reducedMotion}
          showCaret={showStageCaret}
          caretDim={caretDim}
          styleMode={styleMode}
          styleParams={styleParams}
          typeface={state.typeface}
          popDrops={popDrops}
          gravityWell={gravityWell}
          comet={!preloader && !reducedMotion && state.text.trim().length > 0 && (cometSummoned || (qualityTier !== 'low' && state.text.trim().length >= 3))}
          cometKey={cometKey}
          cometSummoned={cometSummoned}
          clickBursts={clickBursts}
          tappedSystem={tappedSystem}
          quality={quality}
          birthStartIndex={preloader ? Math.max(0, preloader.letters - 1) : birthStartIndex}
        />
        ) : scene ? (
        <BloomLazy
          ref={svgRef}
          scene={scene}
          theme={theme}
          backgroundMode={state.backgroundMode}
          prunedIds={prunedSet}
          stillIds={stillIds}
          ghosts={ghosts}
          displayText={displayText}
          viewBox={viewBox}
          fit={fit}
          exportFit={exportFit}
          caretStill={reducedMotion}
          ambientPhase={reducedMotion ? 'idle' : ambientPhase}
          ambientCycle={ambientCycle}
          perchIndex={perchIndex}
          styleMode={styleMode}
          styleParams={styleParams}
          typeface={state.typeface}
          butterflyPoses={reducedMotion ? reducedButterflyPoses : butterflyPoses}
          fallingRoses={fallingRoses}
          popDrops={popDrops}
          caretDim={caretDim}
          showCaret={showStageCaret}
          birthStartIndex={preloader ? Math.max(0, preloader.letters - 1) : birthStartIndex}
          quality={quality}
          clickBursts={clickBursts}
          tappedPlant={tappedPlant}
        />
        ) : null}
        </Suspense></ChunkBoundary>

        {/* Typing lives on the stage. This real input stays visually
            hidden so mobile keyboards open on tap, with its label and
            help text intact for screen readers. The blinking caret in
            the garden is its visible face. */}
        <label className="sr-only" htmlFor="typeverse-text">Your words</label>
        <input
          ref={inputRef}
          id="typeverse-text"
          className="stage-input"
          value={compositionDraft ?? state.text}
          onCompositionStart={(event) => {
            composingRef.current = true;
            compositionCommitRef.current = null;
            setCompositionDraft(event.currentTarget.value);
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            const value = event.currentTarget.value;
            compositionCommitRef.current = { value, at: Date.now() };
            setCompositionDraft(null);
            handleTextChange(value);
          }}
          onBlur={() => { commitComposition(); }}
          onChange={(event) => {
            const value = event.target.value;
            if (composingRef.current || shouldHoldCompositionDraft(event.nativeEvent as InputEvent)) {
              composingRef.current = true;
              setCompositionDraft(value);
              return;
            }
            // Only the immediate trailing change is a duplicate.
            // A stale guard used to swallow retyping the same
            // value after a Backspace with no change event.
            if (compositionCommitRef.current?.value === value
              && Date.now() - compositionCommitRef.current.at < 120) {
              compositionCommitRef.current = null;
              return;
            }
            compositionCommitRef.current = null;
            handleTextChange(value);
          }}
          onKeyDown={handleInputKeyDown}
          autoComplete="off" dir="auto"
          autoCapitalize="off"
          inputMode="text"
          enterKeyHint="enter"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby="typeverse-help"
        />
        <span id="typeverse-help" className="sr-only">
          {isCosmic
            ? 'Typing orbits planets around your words. Drag to bend gravity. Press Enter to clear. Use Undo to restore.'
            : 'Typing grows the Bloom world around your words. Press Enter to clear. Use Undo to restore.'}
        </span>

        {/* Minimal corner chrome. Hidden entirely while the preloader
            types on the blank stage; it pops up whole the moment
            TYPEVERSE is complete. */}
        {chromeVisible && (
        <>
        <div className="chrome-top">
        <p className={`project-credit${chromeClass}`}>
          a project by{' '}
          <a
            href="https://abdulsaboor.is-a.dev"
            target="_blank"
            rel="noreferrer"
            aria-label="Abdul Saboor (opens abdulsaboor.is-a.dev in a new tab)"
          >
            Abdul Saboor
            {' - presented by '}
            <a href="https://hasnain-nine.vercel.app/" target="_blank" rel="noreferrer">Hasnain</a>
          </a>
        </p>
        <div className={`chrome-top-left${chromeClass}`}>
          <div className="segmented action-toggle" role="group" aria-label={isCosmic ? 'System actions' : 'Garden actions'}>
            <button type="button" className="action-primary" onClick={() => { void share(); }} aria-busy={shareBusy} aria-disabled={!state.text.trim()} aria-label={isCosmic ? 'Share system' : 'Share garden'} title={state.text.trim() ? (isCosmic ? 'Share this exact system (Alt+S)' : 'Share this exact garden (Alt+S)') : 'Add a word first, then share (Alt+S)'} aria-keyshortcuts="Alt+S">{shareBusy ? 'sharing' : shareDone || 'share'}</button>
            <button type="button" onClick={regrow} aria-disabled={!state.text.trim()} aria-label={isCosmic ? 'Regrow system' : 'Regrow garden'} title={wordsActionState(state.text, 'Regrow').enabled ? 'Grow the same words in a new arrangement (Alt+R)' : 'Add a word first, then regrow it (Alt+R)'} aria-keyshortcuts="Alt+R"><span className="action-full">regrow</span><span className="action-short">new</span></button>
            <button type="button" onClick={undo} disabled={history.length === 0} aria-label="Undo last change" title={`${undoActionState(history.length).reason} (Ctrl+Z)`} aria-keyshortcuts="Control+Z Meta+Z">undo</button>
            <button
              ref={moreButtonRef}
              type="button"
              className="more-button"
              aria-label="More actions"
              aria-haspopup="true"
              aria-expanded={moreOpen}
              title="Clear, help and shortcuts"
              onClick={() => setMoreOpen((open) => !open)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                setMoreOpen(true);
                window.requestAnimationFrame(() => {
                  const items = moreMenuRef.current
                    ?.querySelectorAll<HTMLButtonElement>('button');
                  items?.[event.key === 'ArrowDown' ? 0 : items.length - 1]
                    ?.focus({ preventScroll: true });
                });
              }}
            >
              <span aria-hidden="true">•••</span>
            </button>
          </div>
          {moreOpen && (
            <div
              ref={moreMenuRef}
              className="more-menu"
              role="group"
              aria-label="More actions"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)
                  && event.relatedTarget !== moreButtonRef.current) setMoreOpen(false);
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === 'Home' ? 0
                  : event.key === 'End' ? items.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items[next]?.focus({ preventScroll: true });
              }}
            >
              <button
                type="button"
                aria-disabled={!state.text}
                title={state.text ? 'Clear the stage. Undo restores your words' : 'Nothing to clear yet'}
                onClick={() => { setMoreOpen(false); clearGarden(); }}
              >
                Clear words
              </button>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-keyshortcuts="Control+/ Meta+/"
                title="Keyboard shortcuts and help (Ctrl+/)"
                onClick={(event) => {
                  helpReturnFocusRef.current = moreButtonRef.current ?? event.currentTarget;
                  helpKeyboardRef.current = viewportRef.current.keyboardOpen;
                  setMoreOpen(false);
                  setHelpOpen(true);
                }}
              >
                Help and shortcuts
              </button>
              <p className="more-credit">typeverse by Abdul Saboor - presented by Hasnain</p>
            </div>
          )}
        </div>

        <div className={`chrome-top-right${chromeClass}`}>
          <div className="style-row">
            <div className="chrome-group chrome-group-right">
              <div className="segmented style-toggle" role="group" aria-label="Style">
                {STYLE_ORDER.map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={styleMode === id}
                    aria-label={`${STYLE_LABELS[id]} style`}
                    title={`${STYLE_LABELS[id]} style${id === 'original' ? ': solid artwork, no slider' : ': slider appears below'}`}
                    className={styleMode === id ? 'selected' : undefined}
                    onClick={() => changeStyle(id)}
                  >
                    <span aria-hidden="true">{STYLE_GLYPHS[id]}</span>
                    <span className="style-selected-name" data-selected={styleMode === id || undefined} aria-hidden="true">{id === 'cross-stitch' ? 'stitch' : id}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="slider-row">{styleSlider ?? <div className="style-slider-slot" aria-hidden="true" />}</div>
          <div className="chrome-second-row">
            <div className="chrome-group">
              {modeToggle}
            </div>
            <div className="chrome-group chrome-group-right">
              <div className="segmented world-toggle" role="group" aria-label="World">
                <button type="button" aria-pressed={state.world === 'bloom'} className={state.world === 'bloom' ? 'selected' : undefined} aria-label="Bloom world" title="Bloom world: roses, leaves and vines (Alt+B)" aria-keyshortcuts="Alt+B" onMouseEnter={() => { void loadBloomScene(true).catch(() => {}); }} onFocus={() => { void loadBloomScene(true).catch(() => {}); }} onClick={() => changeWorld('bloom')}>bloom</button>
                <button type="button" aria-pressed={isCosmic} className={isCosmic ? 'selected' : undefined} aria-label="Cosmic world" title="Cosmic world: planets, orbits and constellations (Alt+C)" aria-keyshortcuts="Alt+C" onMouseEnter={() => { void loadCosmicScene(true).catch(() => {}); }} onFocus={() => { void loadCosmicScene(true).catch(() => {}); }} onClick={() => changeWorld('cosmic')}>cosmic</button>
              </div>
            </div>
            <div className="chrome-group chrome-group-right visitor-trigger-group">
              <button
                type="button"
                className="pill visitor-trigger"
                aria-label={isCosmic ? 'Call comet visitor' : 'Call butterfly visitor'}
                aria-disabled={Boolean(visitorSummonBlocker())}
                aria-keyshortcuts="Alt+V"
                title={visitorSummonBlocker() ?? (isCosmic
                  ? 'Call the comet visitor now (Alt+V)'
                  : 'Call the butterfly visitor now (Alt+V)')}
                onClick={() => { summonVisitor('button'); focusStage(); }}
              >
                <span aria-hidden="true">{isCosmic ? '☄' : '✿'}</span>
                <span className="visitor-label" aria-hidden="true">visitor</span>
              </button>
            </div>
          </div>
        </div>
        </div>

        {!state.text && (
        <p className={`hint${chromeClass}`} role="note" aria-label={`Keyboard hints: ${(hasTyped ? shortHintForWorld(state.world) : hintForWorldStyle(state.world, styleMode)).replace(/\s+/g, ' ')}`}>
          <span className="hint-full">{hasTyped ? shortHintForWorld(state.world) : hintForWorldStyle(state.world, styleMode)}</span>
          <span className="hint-compact">{hasTyped ? shortHintForWorld(state.world, true) : hintForWorldStyle(state.world, styleMode, true)}</span>
        </p>
        )}

        <div ref={dockRef} className={`chrome-bottom-right dock${chromeClass}`}>
          <div className="chrome-group chrome-group-right background-group">
          <div className="typeface-bar" role="group" aria-label="Typeface">
            {TYPEFACE_ORDER.map((id) => {
              const face = TYPEFACES[id];
              const selected = id === state.typeface;
              return (
                <button
                  key={id}
                  type="button"
                  className={selected ? 'typeface-option selected' : 'typeface-option'}
                  aria-pressed={selected}
                  aria-label={`${face.label} typeface`}
                  title={`${face.label} typeface`}
                  data-typeface-id={id}
                  tabIndex={selected ? 0 : -1}
                  onMouseEnter={() => registerTypeface(id)}
                  onFocus={() => registerTypeface(id)}
                  onKeyDown={(event) => {
                    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const index = TYPEFACE_ORDER.indexOf(id);
                    const nextIndex = event.key === 'Home' ? 0
                      : event.key === 'End' ? TYPEFACE_ORDER.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + TYPEFACE_ORDER.length) % TYPEFACE_ORDER.length;
                    const nextId = TYPEFACE_ORDER[nextIndex];
                    changeTypeface(nextId);
                    event.currentTarget.parentElement
                      ?.querySelector<HTMLButtonElement>(`[data-typeface-id="${nextId}"]`)
                      ?.focus({ preventScroll: true });
                  }}
                  onClick={() => changeTypeface(id)}
                >
                  <span aria-hidden="true" className="typeface-aa" style={{ fontFamily: face.stack, fontWeight: face.weight }}>Aa</span>
                  <span aria-hidden="true" className="typeface-name">{face.label}</span>
                </button>
              );
            })}
          </div>
          <div className="background-controls">
          <button
            type="button"
            className="pill background-mode-toggle"
            aria-pressed={state.backgroundMode === 'themed'}
            data-mode={state.backgroundMode}
            aria-label={`Background mode: ${BACKGROUND_MODE_LABELS[state.backgroundMode]}. Switch to ${state.backgroundMode === 'minimal' ? 'Themed' : 'Minimal'}`}
            aria-keyshortcuts="Alt+M"
            title={state.backgroundMode === 'minimal'
              ? `Minimal: flat ${theme.label}. Switch to Themed (Alt+M)`
              : `Themed: ${isCosmic ? 'Cosmic sky' : 'Bloom garden'} in ${theme.label}. Switch to Minimal (Alt+M)`}
            onClick={() => changeBackgroundMode(state.backgroundMode === 'minimal' ? 'themed' : 'minimal')}
          >
            {state.backgroundMode}
          </button>
          <div className="theme-dots" role="group" aria-label="Background palette">
            {WORLD_PALETTES[state.world].map((id) => {
              const option = BACKGROUNDS[id];
              const selected = id === state.background;
              return (
                <button
                  key={id}
                  type="button"
                  className={selected ? 'theme-dot selected' : 'theme-dot'}
                  aria-pressed={selected}
                  aria-label={`${option.label} background: ${option.description}`}
                  title={`${option.label}: ${option.description}`}
                  data-palette-id={id}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={(event) => {
                    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const palettes = WORLD_PALETTES[state.world];
                    const index = palettes.indexOf(id);
                    const nextIndex = event.key === 'Home' ? 0
                      : event.key === 'End' ? palettes.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + palettes.length) % palettes.length;
                    const nextId = palettes[nextIndex];
                    changeBackground(nextId);
                    event.currentTarget.parentElement
                      ?.querySelector<HTMLButtonElement>(`[data-palette-id="${nextId}"]`)
                      ?.focus({ preventScroll: true });
                  }}
                  onClick={() => changeBackground(id)}
                >
                  <span
                    className="dot-face"
                    style={{
                      background: `linear-gradient(135deg, ${option.page} 0 54%, ${option.dotFlower} 54% 80%, ${option.dotVine} 80% 100%)`,
                      borderColor: 'rgba(0, 0, 0, 0.38)',
                    }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="pill pill-primary export-pill"
            aria-label={isCosmic ? 'Export system' : 'Export garden'}
            onMouseEnter={() => { void loadExportPanel(true).catch(() => {}); }}
            onFocus={() => { void loadExportPanel(true).catch(() => {}); }}
            onClick={(event) => { exportReturnFocusRef.current = event.currentTarget; setMoreOpen(false); cancelPreloader(); commitComposition(); flushPendingStyle(); clearClickMotion(); setExportOrigin('type'); setExportOpen(true); }}
            title={preloader ? 'Skip the intro and open Export (Alt+E)' : state.text.trim() ? 'Export loop, still or vector (Alt+E)' : 'Open Export. Add a word there before saving (Alt+E)'}
            aria-keyshortcuts="Alt+E"
          >
            Export
          </button>
          </div>
          </div>
        </div>
        </>
        )}
      </section>
      )}

      {exportOpen && mode === 'type' && (
        <ChunkBoundary resetKey={exportAttempt} fallback={(
          <div className="panel-loading" role="alert">
            <span>Export did not load.</span>
            <button type="button" onClick={() => setExportAttempt((n) => n + 1)}>Retry</button>
            <button type="button" onClick={() => setExportOpen(false)}>Close Export</button>
          </div>
        )}>
        <Suspense fallback={(
          <div className="panel-loading" role="status">
            <span>Loading export</span>
            <button type="button" onClick={() => { window.__typeverseChunkCancelledAt = Date.now(); setExportOpen(false); }}>Cancel</button>
          </div>
        )}>
        <ExportLazy
          text={state.text}
          seed={state.seed}
          theme={theme}
          backgroundMode={state.backgroundMode}
          styleMode={styleMode}
          styleParams={styleParams}
          typeface={state.typeface}
          reducedMotion={reducedMotion}
          glyphVersion={glyphVersion}
          announce={announce}
          prunedIds={state.prunedIds}
          world={state.world}
          quality={quality}
          fullQuality={fullQualityExport}
          onFullQualityChange={setFullQualityExport}
          onExportingChange={setExportExporting}
          onClose={(intent?: 'type') => {
            setExportOpen(false);
            if (intent !== 'type' && exportOrigin === 'poster') {
              switchMode('poster');
              return;
            }
            if (intent === 'type') setExportOrigin('type');
            window.setTimeout(() => {
              if (intent === 'type') {
                inputRef.current?.focus({ preventScroll: true });
                return;
              }
              const trigger = exportReturnFocusRef.current;
              if (trigger?.matches(':focus-visible') || document.activeElement === document.body) {
                (trigger ?? inputRef.current)?.focus({ preventScroll: true });
              } else {
                inputRef.current?.focus({ preventScroll: true });
              }
            }, 0);
          }}
        />
        </Suspense></ChunkBoundary>
      )}

      {helpOpen && (
        <div
          className="help-overlay"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              setHelpOpen(false);
              window.setTimeout(
                () => (helpReturnFocusRef.current ?? moreButtonRef.current)?.focus({ preventScroll: true }), 0,
              );
            }
          }}
        >
          <section
            className="help-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="typeverse-help-title"
            aria-describedby="typeverse-help-summary"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              // The dialog itself is in the cycle, so keyboard
              // users can reach and scroll its content instead
              // of bouncing on the close button forever.
              const focusable = [
                event.currentTarget,
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not([disabled]), a[href], input:not([disabled])',
                ),
              ];
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
          >
            <div className="help-dialog-head">
              <h2 id="typeverse-help-title">Typeverse help</h2>
              <button
                ref={helpCloseRef}
                type="button"
                className="help-close"
                aria-label="Close help"
                onClick={() => {
                  setHelpOpen(false);
                  // Help opened over an open phone keyboard gives
                  // the keyboard back; keyboard journeys keep
                  // their return focus on More.
                  if (helpKeyboardRef.current
                    && window.matchMedia?.('(pointer: coarse)').matches) {
                    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
                  } else {
                    window.setTimeout(
                      () => (helpReturnFocusRef.current ?? moreButtonRef.current)?.focus({ preventScroll: true }), 0,
                    );
                  }
                  helpKeyboardRef.current = false;
                }}
              >
                ×
              </button>
            </div>
            <p id="typeverse-help-summary">
              Type anywhere on the stage. Space separates words, Backspace removes a letter,
              and Enter clears. Tap {isCosmic ? 'a planet to pulse its orbit and call the comet' : 'a rose to pop drops and call the butterfly visitor'}. Drag to {isCosmic ? 'bend gravity' : 'prune stems'}.
            </p>
            <h3>On touch</h3>
            <p className="help-touch">
              Tap the stage to open the keyboard and type. Tap {isCosmic ? 'a planet' : 'a rose'} to play, drag to {isCosmic ? 'bend gravity' : 'prune stems'}.
              The dots change background, the glyphs change style, and bloom / cosmic change world. Your words stay put.
            </p>
            <h3>Shortcuts</h3>
            <dl className="shortcut-list">
              <div><dt><kbd>Ctrl</kbd> + <kbd>/</kbd></dt><dd>Open or close this help</dd></div>
              <div><dt><kbd>Ctrl</kbd> + <kbd>Z</kbd></dt><dd>Undo one typing burst</dd></div>
              <div><dt><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> / <kbd>Ctrl</kbd> + <kbd>Y</kbd></dt><dd>Redo</dd></div>
              <div><dt><kbd>Ctrl</kbd> + <kbd>Backspace</kbd></dt><dd>Delete the last word</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>B</kbd> / <kbd>C</kbd></dt><dd>Bloom / Cosmic world</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>S</kbd></dt><dd>Share</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>R</kbd></dt><dd>Regrow</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>E</kbd></dt><dd>Export</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>P</kbd></dt><dd>Type / Poster mode</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>M</kbd></dt><dd>Minimal / Themed background</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>V</kbd></dt><dd>Call the butterfly or comet visitor</dd></div>
              <div><dt><kbd>Alt</kbd> + <kbd>X</kbd></dt><dd>Prune one Bloom stem</dd></div>
              <div><dt><kbd>Esc</kbd></dt><dd>Close panels, or cancel a running export</dd></div>
            </dl>
            <p className="help-note">
              World, style and background are independent. Changing one keeps your words.
            </p>
          </section>
        </div>
      )}

      <div className={toast && toastVisible ? 'toast visible' : 'toast sr-only-toast'} role="status" aria-live="polite" aria-atomic="true">
        {/* Keyed so a repeated identical message re-announces.
            No focusable dismiss inside the live region: it
            expired under keyboard focus and dropped it. */}
        <span key={toastNonce}>{toast}</span>
      </div>
    </main>
  );
}
