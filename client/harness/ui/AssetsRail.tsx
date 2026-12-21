// Files the session created or edited: image thumbnails in a 2-column grid, then
// the other files with new/edited labels. On a phone the rail collapses into a
// "Files (N)" button that opens the same list in a popup.
import React from 'react';
import { Button, Modal, Pressable } from 'ugly-app/client';
import type { Asset } from '../assets/sessionAssets';
import { isGeneratedPath } from './assetSpendModel';
import { FileLink, useOpenFile } from './FileLink';
import { LocalFilesContext } from './localFiles';
import { loadPreview } from '../native/loadPreview';
import { createLimiter } from '../native/limiter';
import { useRouter } from '../../router';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

/** Files (and pictures) listed before "Show all": a long session changes hundreds. */
const RAIL_MAX = 60;
export const THUMB_MAX_BYTES = 2 * 1024 * 1024;
const thumbSlot = createLimiter(2);

/** Load a thumbnail only once visible, two reads at a time, images up to 2 MB. */
function useThumb(path: string): {
  url: string | null;
  ready: boolean;
  ref: React.RefObject<HTMLElement | null>;
} {
  const ref = React.useRef<HTMLElement | null>(null);
  const [visible, setVisible] = React.useState(false);
  const [state, setState] = React.useState<{
    url: string | null;
    ready: boolean;
  }>({ url: null, ready: false });
  React.useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => {
      io.disconnect();
    };
  }, []);
  React.useEffect(() => {
    if (!visible) return;
    let alive = true;
    const isAlive = (): boolean => alive;
    let url: string | null = null;
    void thumbSlot(async () => {
      if (!isAlive()) return;
      const r = await loadPreview(path, 'image', 0, THUMB_MAX_BYTES);
      if (r.type === 'image') url = r.url;
      if (isAlive()) setState({ url, ready: true });
      else if (url !== null) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [visible, path]);
  return { ...state, ref };
}

function Thumb({
  asset,
  cwd,
  generated,
}: {
  asset: Asset;
  cwd: string;
  generated: boolean;
}): React.ReactElement {
  const open = useOpenFile(cwd);
  const { url, ready, ref: tileRef } = useThumb(asset.path);
  const ref = React.useRef(false);
  return (
    <span
      ref={tileRef}
      style={{ display: 'block' }}
      onClickCapture={(e) => {
        ref.current = e.metaKey || e.ctrlKey;
      }}
    >
      <Pressable
        data-id={`asset-${asset.path}`}
        aria-label={`Preview ${asset.path}`}
        onPress={() => {
          const mod = ref.current;
          ref.current = false;
          open(asset.path, mod);
        }}
        style={{
          borderRadius: 10,
          overflow: 'hidden',
          background: v('raised'),
          aspectRatio: '1 / 1',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
        }}
      >
        {url !== null ? (
          <img
            alt=""
            src={url}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <span
            style={{
              fontSize: 11,
              color: v('muted'),
              padding: 6,
              textAlign: 'center',
              overflowWrap: 'anywhere',
            }}
          >
            {!ready ? '' : asset.path.slice(asset.path.lastIndexOf('/') + 1)}
          </span>
        )}
        <span
          style={{
            position: 'absolute',
            left: 6,
            bottom: 6,
            fontSize: 10.5,
            padding: '1px 6px',
            borderRadius: 6,
            background: v('surface'),
            color: v('muted'),
          }}
        >
          {asset.change}
          {generated ? ' · generated' : ''}
        </span>
      </Pressable>
    </span>
  );
}

function FileRow({
  asset,
  cwd,
  generated,
}: {
  asset: Asset;
  cwd: string;
  generated: boolean;
}): React.ReactElement {
  const name = asset.path.slice(asset.path.lastIndexOf('/') + 1);
  const tag: React.CSSProperties = {
    fontSize: 11,
    flexShrink: 0,
    whiteSpace: 'nowrap',
  };
  return (
    <div
      data-id={`asset-${asset.path}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 0',
        minWidth: 0,
      }}
    >
      <span style={{ flex: 1, minWidth: 0 }}>
        <FileLink path={asset.path} cwd={cwd} label={name} row />
      </span>
      {!asset.insideRepo && (
        <span
          data-id="asset-outside"
          style={{ ...tag, color: v('muted'), opacity: 0.8 }}
        >
          outside repo
        </span>
      )}
      {generated && (
        <span data-id="asset-generated" style={{ ...tag, color: v('muted') }}>
          generated
        </span>
      )}
      <span
        style={{ ...tag, color: asset.change === 'new' ? v('ok') : v('muted') }}
      >
        {asset.change}
      </span>
    </div>
  );
}

export function AssetsList({
  assets,
  cwd,
  generated,
}: {
  assets: Asset[];
  cwd: string;
  /** Absolute paths the session generated with a paid tool. */
  generated?: ReadonlySet<string>;
}): React.ReactElement {
  const images = assets.filter((a) => a.kind === 'image' && a.insideRepo);
  const others = assets.filter((a) => !(a.kind === 'image' && a.insideRepo));
  const [all, setAll] = React.useState(false);
  const cut = <T,>(xs: T[]): T[] => (all ? xs : xs.slice(0, RAIL_MAX));
  const hidden =
    images.length + others.length - cut(images).length - cut(others).length;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        fontFamily: SANS,
      }}
    >
      {images.length > 0 && (
        <div
          data-id="assets-images"
          style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}
        >
          {cut(images).map((a) => (
            <Thumb
              key={a.path}
              asset={a}
              cwd={cwd}
              generated={
                generated !== undefined && isGeneratedPath(generated, a.path)
              }
            />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div
          data-id="assets-files"
          style={{
            display: 'flex',
            flexDirection: 'column',
            fontSize: 13,
            fontFamily: MONO,
          }}
        >
          {cut(others).map((a) => (
            <FileRow
              key={a.path}
              asset={a}
              cwd={cwd}
              generated={
                generated !== undefined && isGeneratedPath(generated, a.path)
              }
            />
          ))}
        </div>
      )}
      {hidden > 0 && (
        <Button
          data-id="assets-show-all"
          variant="ghost"
          onClick={() => {
            setAll(true);
          }}
        >
          {`Show ${hidden} more`}
        </Button>
      )}
    </div>
  );
}

function RailPopup({
  assets,
  cwd,
  generated,
  onClose,
}: {
  assets: Asset[];
  cwd: string;
  generated?: ReadonlySet<string>;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <Modal
      title={`Files (${assets.length})`}
      onClose={onClose}
      width={420}
      data-id="assets-popup"
    >
      <div style={{ ...themeVars(mode), color: v('text') }}>
        <AssetsList
          assets={assets}
          cwd={cwd}
          {...(generated !== undefined ? { generated } : {})}
        />
      </div>
    </Modal>
  );
}

export function AssetsRail({
  assets,
  cwd,
  compact,
  generated,
}: {
  assets: Asset[];
  cwd: string;
  compact: boolean;
  generated?: ReadonlySet<string>;
}): React.ReactElement | null {
  const router = useRouter();
  const local = React.useContext(LocalFilesContext);
  if (compact && assets.length === 0) return null;
  if (compact) {
    return (
      <div style={{ padding: '6px 16px 0', display: 'flex' }}>
        <Button
          data-id="assets-button"
          variant="ghost"
          onClick={() => {
            const popup = router.openPopup(
              <LocalFilesContext.Provider value={local}>
                <RailPopup
                  assets={assets}
                  cwd={cwd}
                  {...(generated !== undefined ? { generated } : {})}
                  onClose={() => {
                    popup.hide();
                  }}
                />
              </LocalFilesContext.Provider>,
              { mode: 'transient' },
            );
          }}
        >
          {`Files (${assets.length})`}
        </Button>
      </div>
    );
  }
  return (
    <aside
      data-id="assets-rail"
      style={{
        width: 280,
        flexShrink: 0,
        overflowY: 'auto',
        paddingTop: 'calc(22px + var(--safe-area-inset-top))',
        paddingBottom: 'calc(22px + var(--safe-area-inset-bottom))',
        paddingLeft: 20,
        paddingRight: 'calc(20px + var(--safe-area-inset-right))',
        borderLeft: `1px solid ${v('line')}`,
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          fontSize: 12.5,
          fontWeight: 600,
          color: v('muted'),
          marginBottom: 12,
        }}
      >{`Files (${assets.length})`}</div>
      {assets.length === 0 && (
        <div data-id="assets-empty" style={{ color: v('muted'), fontSize: 13 }}>
          No files in this session yet.
        </div>
      )}
      <AssetsList
        assets={assets}
        cwd={cwd}
        {...(generated !== undefined ? { generated } : {})}
      />
    </aside>
  );
}
