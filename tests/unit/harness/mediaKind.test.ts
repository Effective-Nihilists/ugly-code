import { describe, expect, it } from 'vitest';
import {
  MEDIA_CAP_BYTES,
  mediaKindForPath,
} from '../../../client/harness/native/mediaKind';

describe('mediaKindForPath', () => {
  it('sorts by extension, case-insensitive', () => {
    expect(mediaKindForPath('/a/b/Logo.PNG')).toEqual({
      kind: 'image',
      mime: 'image/png',
    });
    expect(mediaKindForPath('/a/clip.mp4')?.kind).toBe('video');
    expect(mediaKindForPath('/a/clip.M4V')?.kind).toBe('video');
    expect(mediaKindForPath('/a/song.flac')?.kind).toBe('audio');
    expect(mediaKindForPath('/a/x.aac')?.kind).toBe('audio');
    expect(mediaKindForPath('/a/x.bmp')?.kind).toBe('image');
    expect(mediaKindForPath('/a/x.ico')?.kind).toBe('image');
  });
  it('treats svg as an image', () => {
    expect(mediaKindForPath('/a/i.svg')).toEqual({
      kind: 'image',
      mime: 'image/svg+xml',
    });
  });
  it('is null for code, extensionless and dotted folders', () => {
    expect(mediaKindForPath('/a/x.ts')).toBeNull();
    expect(mediaKindForPath('/a/Makefile')).toBeNull();
    expect(mediaKindForPath('/a.png/readme')).toBeNull();
  });
  it('caps video at 100 MB, models at 32 MB and images and audio at 20 MB', () => {
    expect(MEDIA_CAP_BYTES.ugm).toBe(32 * 1024 * 1024);
    expect(MEDIA_CAP_BYTES.video).toBe(100 * 1024 * 1024);
    expect(MEDIA_CAP_BYTES.image).toBe(20 * 1024 * 1024);
    expect(MEDIA_CAP_BYTES.audio).toBe(20 * 1024 * 1024);
  });
});
