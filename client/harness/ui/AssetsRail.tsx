// Files the session created or edited: image thumbnails in a 2-column grid, then
// the other files with new/edited labels. On a phone the rail collapses into a
// "Files (N)" button that opens the same list in a popup.
import React from 'react';
import { Button, Modal, Pressable } from 'ugly-app/client';
import type { Asset } from '../assets/sessionAssets';
import { FileLink, useOpenFile } from './FileLink';
import { usePreview } from './FilePreview';
import { useRouter } from '../../router';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

function Thumb({ asset, cwd }: { asset: Asset; cwd: string }): React.ReactElement {
  const open = useOpenFile(cwd);
  const pv = usePreview(asset.path, 'image', 0);
  const ref = React.useRef(false);
  return (
    <span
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
        style={{ borderRadius: 10, overflow: 'hidden', background: v('raised'), aspectRatio: '1 / 1', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}
      >
        {pv?.type === 'image' ? (
          <img alt="" src={pv.url} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <span style={{ fontSize: 11, color: v('muted'), padding: 6, textAlign: 'center', overflowWrap: 'anywhere' }}>
            {pv === null ? '' : asset.path.slice(asset.path.lastIndexOf('/') + 1)}
          </span>
        )}
        <span style={{ position: 'absolute', left: 6, bottom: 6, fontSize: 10.5, padding: '1px 6px', borderRadius: 6, background: v('surface'), color: v('muted') }}>
          {asset.change}
        </span>
      </Pressable>
    </span>
  );
}

function FileRow({ asset, cwd }: { asset: Asset; cwd: string }): React.ReactElement {
  const name = asset.path.slice(asset.path.lastIndexOf('/') + 1);
  return (
    <div data-id={`asset-${asset.path}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', minWidth: 0 }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <FileLink path={asset.path} cwd={cwd} label={name} />
      </span>
      {!asset.insideRepo && <span style={{ fontSize: 11, color: v('muted') }}>outside repo</span>}
      <span style={{ fontSize: 11, color: asset.change === 'new' ? v('ok') : v('muted'), flexShrink: 0 }}>{asset.change}</span>
    </div>
  );
}

export function AssetsList({ assets, cwd }: { assets: Asset[]; cwd: string }): React.ReactElement {
  const images = assets.filter((a) => a.kind === 'image' && a.insideRepo);
  const others = assets.filter((a) => !(a.kind === 'image' && a.insideRepo));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontFamily: SANS }}>
      {images.length > 0 && (
        <div data-id="assets-images" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {images.map((a) => (
            <Thumb key={a.path} asset={a} cwd={cwd} />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div data-id="assets-files" style={{ display: 'flex', flexDirection: 'column', fontSize: 13, fontFamily: MONO }}>
          {others.map((a) => (
            <FileRow key={a.path} asset={a} cwd={cwd} />
          ))}
        </div>
      )}
    </div>
  );
}

function RailPopup({ assets, cwd, onClose }: { assets: Asset[]; cwd: string; onClose: () => void }): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <Modal title={`Files (${assets.length})`} onClose={onClose} width={420} data-id="assets-popup">
      <div style={{ ...themeVars(mode), color: v('text') }}>
        <AssetsList assets={assets} cwd={cwd} />
      </div>
    </Modal>
  );
}

export function AssetsRail({ assets, cwd, compact }: { assets: Asset[]; cwd: string; compact: boolean }): React.ReactElement | null {
  const router = useRouter();
  if (assets.length === 0) return null;
  if (compact) {
    return (
      <div style={{ padding: '6px 16px 0', display: 'flex' }}>
        <Button
          data-id="assets-button"
          variant="ghost"
          onClick={() => {
            const popup = router.openPopup(
              <RailPopup
                assets={assets}
                cwd={cwd}
                onClose={() => {
                  popup.hide();
                }}
              />,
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
      style={{ width: 280, flexShrink: 0, overflowY: 'auto', padding: '22px 20px', borderLeft: `1px solid ${v('line')}`, boxSizing: 'border-box' }}
    >
      <div style={{ fontSize: 12.5, fontWeight: 600, color: v('muted'), marginBottom: 12 }}>{`Files (${assets.length})`}</div>
      <AssetsList assets={assets} cwd={cwd} />
    </aside>
  );
}
