import React from 'react';
import type { ProxyHandle } from '../proxy/proxyClient';

export function useVoice(session: string, onError: (message: string) => void) {
  const current = React.useRef<(() => void) | null>(null);
  const [status, setStatus] = React.useState('');
  React.useEffect(
    () => () => {
      current.current?.();
    },
    [session],
  );
  function start(live: NonNullable<ProxyHandle['live']>) {
    if (current.current) return;
    const key = crypto.randomUUID();
    let peer: RTCPeerConnection | undefined;
    let stream: MediaStream | undefined;
    let requested = false;
    const audio = new Audio();
    const hide = () => {
      if (document.hidden) stop();
    };
    const stop = () => {
      if (current.current !== stop) return;
      current.current = null;
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', hide);
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
      peer?.close();
      audio.pause();
      audio.srcObject = null;
      setStatus('');
      if (requested)
        void live({ action: 'stop', key }).catch(() => {
          onError('Microphone stopped. Could not confirm Codex disconnected.');
        });
    };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', hide);
    current.current = stop;
    setStatus('Connecting voice');
    async function connect() {
      if (!('mediaDevices' in navigator) || !('RTCPeerConnection' in window))
        throw new Error('Voice needs microphone and WebRTC support.');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current.current !== stop) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        return;
      }
      const pc = new RTCPeerConnection();
      peer = pc;
      for (const track of stream.getTracks()) {
        track.onended = stop;
        pc.addTrack(track, stream);
      }
      pc.ontrack = (e) => {
        audio.srcObject = new MediaStream([e.track]);
        void audio.play().catch(() => {
          if (current.current === stop) {
            stop();
            onError('Could not play voice audio. Check audio permissions.');
          }
        });
      };
      pc.onconnectionstatechange = () => {
        if (current.current !== stop) return;
        if (pc.connectionState === 'connected') setStatus('Voice active');
        if (['closed', 'failed', 'disconnected'].includes(pc.connectionState))
          stop();
      };
      pc.createDataChannel('oai-events');
      await pc.setLocalDescription(await pc.createOffer());
      if (current.current !== stop) return;
      const offer = pc.localDescription?.sdp;
      if (!offer) throw new Error('No voice offer available.');
      requested = true;
      const answer = await live({ action: 'voice', key, sdp: offer });
      if (current.current !== stop) return;
      if (!answer.sdp)
        throw new Error('Codex did not return a voice connection.');
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    }
    void connect().catch((e: unknown) => {
      if (current.current !== stop) return;
      stop();
      onError(e instanceof Error ? e.message : String(e));
    });
  }
  return {
    start,
    status,
    stop: () => {
      current.current?.();
    },
  };
}
