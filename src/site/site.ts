// The little that moves on the public pages: the teaser's sound, the screenshot viewer.
// No inline script anywhere: the pages allow scripts from this site only.

const $ = <T extends HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);

function teaser() {
  const video = $<HTMLVideoElement>('#teaser'), button = $<HTMLButtonElement>('#sound');
  if (!video || !button) return;
  const film = video.closest('.hero-film');
  // a browser that cannot play the film shows the still picture and no button
  if (video.canPlayType('video/webm; codecs="vp9, opus"') === '' && video.canPlayType('video/webm') === '') { film?.classList.add('still'); return; }
  video.addEventListener('error', () => film?.classList.add('still'), true);
  const quiet = () => { video.muted = true; video.loop = true; button.setAttribute('aria-pressed', 'false'); button.textContent = '♪ Play the teaser with sound'; film?.classList.remove('loud'); void video.play().catch(() => undefined); };
  button.addEventListener('click', () => {
    if (!video.muted) { quiet(); return; }
    video.muted = false; video.loop = false; video.currentTime = 0;
    button.setAttribute('aria-pressed', 'true'); button.textContent = '■ Sound off';
    film?.classList.add('loud');
    void video.play().catch(() => quiet());
  });
  video.addEventListener('ended', quiet);
  // people who asked their system for less motion get a film that waits for them
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { video.removeAttribute('autoplay'); video.pause(); }
}

function lightbox() {
  const box = $('#lightbox');
  if (!box) return;
  const img = box.querySelector('img'), text = box.querySelector('p');
  let from: HTMLElement | null = null;
  const close = () => { box.hidden = true; from?.focus(); };
  for (const b of document.querySelectorAll<HTMLButtonElement>('.shot-btn')) {
    b.addEventListener('click', () => {
      if (!img || !text) return;
      from = b;
      img.src = b.dataset.full ?? '';
      img.alt = b.querySelector('img')?.alt ?? '';
      text.textContent = b.dataset.caption ?? '';
      box.hidden = false;
      $('#lightbox-close')?.focus();
    });
  }
  box.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });
}

teaser();
lightbox();
