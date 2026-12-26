import React from 'react';
import { Button } from 'ugly-app/client';
import { Modal } from '../system/modal/Modal';
import {
  inspectSdkProject,
  isSdkProject,
  type DependencyReport,
} from './sdkProject';

const sections = {
  startup: 'Startup',
  deferred: 'On demand',
  source: 'Cargo source',
  build: 'Build',
  test: 'Test',
};

export function DependencyInspector({ dir }: { dir: string }) {
  const [sdk, setSdk] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [report, setReport] = React.useState<DependencyReport>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let active = true;
    void isSdkProject(dir).then((ok) => {
      if (active) setSdk(ok);
    });
    return () => {
      active = false;
    };
  }, [dir]);
  if (!sdk) return null;
  return (
    <>
      <Button
        variant="ghost"
        data-id="preview-dependencies"
        aria-label="Inspect dependencies"
        onClick={() => {
          setOpen(true);
          setReport(undefined);
          setError('');
          void inspectSdkProject(dir)
            .then(setReport)
            .catch((e: unknown) => {
              setError(
                e instanceof Error ? e.message : 'Could not read dependencies.',
              );
            });
        }}
      >
        Dependencies
      </Button>
      {open && (
        <Modal
          open
          size={660}
          onClose={() => {
            setOpen(false);
          }}
          ariaLabel="Project dependencies"
        >
          <strong>Project dependencies</strong>
          {report ? (
            <>
              <div>
                {report.startupBytes.toLocaleString()} bytes at startup ·{' '}
                {report.totalBytes.toLocaleString()} bytes across all dylibs
              </div>
              <div
                style={{
                  maxHeight: '55vh',
                  overflow: 'auto',
                  overflowWrap: 'anywhere',
                }}
              >
                {!report.rows.length && 'This project has no dependencies.'}
                {Object.entries(sections).map(([key, title]) => {
                  const rows = report.rows.filter(
                    (row) => row.category === key,
                  );
                  return (
                    rows.length > 0 && (
                      <section key={key}>
                        <h3>{title}</h3>
                        {rows.map((row, i) => (
                          <div key={i} style={{ marginBottom: 12 }}>
                            <div>
                              {row.path.join(' → ')}{' '}
                              <strong>{row.version}</strong>
                            </div>
                            <small>
                              {row.reason}
                              {(key === 'startup' || key === 'deferred') &&
                                ' · ' + row.bytes.toLocaleString() + ' bytes'}
                            </small>
                          </div>
                        ))}
                      </section>
                    )
                  );
                })}
              </div>
            </>
          ) : (
            <div role="status">{error || 'Reading lockfiles…'}</div>
          )}
          <Button
            data-id="close-dependencies"
            aria-label="Close dependencies"
            onClick={() => {
              setOpen(false);
            }}
          >
            Close
          </Button>
        </Modal>
      )}
    </>
  );
}
