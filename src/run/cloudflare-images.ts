// Smaller copies of pictures, by Cloudflare Images. 5,000 different ones a month cost nothing; after that it refuses until the next month and sends no bill.
import type { Services } from '../services.ts';

interface Output { response(): Response }
export interface Images { input(s: ReadableStream<Uint8Array>): { transform(o: { width: number; fit: 'scale-down' }): { output(o: { format: 'image/webp'; quality: number; anim: boolean }): Promise<Output> } } }

export const cloudflareImages = (images: Images): NonNullable<Services['shrink']> => async (picture) => {
  try { return new Uint8Array(await (await images.input(picture).transform({ width: 640, fit: 'scale-down' }).output({ format: 'image/webp', quality: 82, anim: false })).response().arrayBuffer()); } catch (e) { console.error('image', e); return null; }
};
