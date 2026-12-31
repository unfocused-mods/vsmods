// An avatar is cropped to a square and made small here, so what is sent is a small picture with no camera data in it.
import { send, toast } from './site.js';
const input = document.getElementById('avatar'), faces = document.getElementById('faces'), SIZE = 256;

input.addEventListener('change', async () => {
  const f = input.files[0]; if (!f) return; input.disabled = true;
  try {
    const b = await createImageBitmap(f).catch(() => { throw new Error('That is not an image.'); }), side = Math.min(b.width, b.height), size = Math.min(side, SIZE), c = Object.assign(document.createElement('canvas'), { width: size, height: size }), x = c.getContext('2d');
    if (size < 16) throw new Error('The image is too small.');
    x.imageSmoothingQuality = 'high'; x.drawImage(b, (b.width - side) / 2, (b.height - side) / 2, side, side, 0, 0, size, size); b.close();
    const small = await new Promise((ok) => { c.toBlob(ok, 'image/webp', 0.9); }), got = await send('/account/avatar', { method: 'PUT', body: small });
    faces.querySelector('[value^="avatars/"]')?.closest('label').remove();
    const l = document.createElement('label'), r = Object.assign(document.createElement('input'), { type: 'radio', name: 'avatar', value: got.avatar, checked: true }), picture = () => { const s = document.createElement('span'); s.className = 'face pic'; s.append(Object.assign(new Image(), { src: got.url, alt: '' })); return s; };
    r.setAttribute('aria-label', 'Uploaded'); l.append(r, picture()); faces.querySelector('legend').after(l);
    for (const old of document.querySelectorAll('#who summary .face, .who .face, .card .face')) old.replaceWith(picture()); toast('Saved.');
  } catch (e) { toast(e.message); } finally { input.disabled = false; input.value = ''; }
});
