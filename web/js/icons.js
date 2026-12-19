// Minimal, consistent stroke icon set (inspired by Lucide, hand-tuned, 24x24 grid).

const ICONS = {
  galaxy:
    '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9.3" ry="4.1" transform="rotate(-28 12 12)"/><circle cx="19.2" cy="7.2" r="1.3" fill="currentColor" stroke="none"/><circle cx="4.8" cy="17" r="0.9" fill="currentColor" stroke="none"/>',
  folder:
    '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2a2 2 0 0 1 1.6.8l1 1.2h7.2A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  "folder-plus":
    '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2a2 2 0 0 1 1.6.8l1 1.2h7.2A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/><path d="M12 11.5v4M10 13.5h4"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  image:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 15.5-4.6-4.6L5.5 20"/>',
  video:
    '<rect x="3" y="5" width="13" height="14" rx="2.5"/><path d="m16 10.3 4.3-2.5a.6.6 0 0 1 .9.5v7.4a.6.6 0 0 1-.9.5L16 13.7z"/>',
  audio:
    '<path d="M9 17.5V5.5l11-2v12"/><circle cx="6.2" cy="17.5" r="2.8"/><circle cx="17.2" cy="15.5" r="2.8"/>',
  document:
    '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  code: '<path d="m8 9.5-4 3 4 3M16 9.5l4 3-4 3M13.6 6l-3.2 12"/>',
  archive:
    '<rect x="3" y="4" width="18" height="5" rx="1.6"/><path d="M5 9v8.5A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5V9M10 13h4"/>',
  executable:
    '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M9.5 2.5v4M14.5 2.5v4M9.5 17.5v4M14.5 17.5v4M2.5 9.5h4M2.5 14.5h4M17.5 9.5h4M17.5 14.5h4"/>',
  model: '<path d="m12 2.5 8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3z"/><path d="m3.5 7.3 8.5 4.8 8.5-4.8M12 12.1v9.4"/>',
  disk: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><path d="M12 3v3M12 18v3"/>',
  star: '<path d="m12 2.6 2.8 5.9 6.5.9-4.7 4.5 1.1 6.5L12 17.3l-5.7 3.1 1.1-6.5L2.7 9.4l6.5-.9z"/>',
  sparkles:
    '<path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7z"/><path d="m18.5 15 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  home: '<path d="M3.5 10.5 12 3l8.5 7.5"/><path d="M5.5 9v10.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9M9.5 21v-6h5v6"/>',
  drive:
    '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 12h19"/><circle cx="17.5" cy="15.8" r="0.9" fill="currentColor" stroke="none"/><path d="M6.5 15.8h5"/>',
  server:
    '<rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/>',
  cloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.7a4.4 4.4 0 0 1-.6 8.8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  upload: '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 16.5v2A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-2"/>',
  download: '<path d="M12 4v12M7.5 11.5 12 16l4.5-4.5"/><path d="M4 16.5v2A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-2"/>',
  refresh:
    '<path d="M20 11a8 8 0 0 0-14.4-4.2L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.4 4.2L20 15.5"/><path d="M20 20v-4.5h-4.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  "arrow-up": '<path d="M12 20V4M5.5 10.5 12 4l6.5 6.5"/>',
  "arrow-left": '<path d="M20 12H4M10.5 5.5 4 12l6.5 6.5"/>',
  "arrow-right": '<path d="M4 12h16M13.5 5.5 20 12l-6.5 6.5"/>',
  "chevron-right": '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
  "chevron-down": '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
  trash:
    '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.2a1.8 1.8 0 0 0 1.8 1.8h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7M10 11v6M14 11v6"/>',
  pencil: '<path d="M4 20h4.2L20 8.2a2.1 2.1 0 0 0-3-3L5.2 17z"/><path d="m14.5 6.5 3 3"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.2a2.9 2.9 0 1 1 4.1 2.6c-.8.4-1.3 1-1.3 1.9"/><circle cx="12" cy="17.2" r="0.9" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off":
    '<path d="M3 3l18 18M10.6 6.1c.5-.1.9-.1 1.4-.1 6 0 9.5 6 9.5 6a16 16 0 0 1-2.7 3.5M6.3 7.4A16.4 16.4 0 0 0 2.5 12s3.5 6 9.5 6c1.6 0 3-.4 4.2-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.7" r="1" fill="currentColor" stroke="none"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  alert: '<path d="M10.3 4.3 2.8 17.2A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-2.8L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9v4.5"/><circle cx="12" cy="16.6" r="0.9" fill="currentColor" stroke="none"/>',
  "zoom-in": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6M8 11h6M11 8v6"/>',
  "zoom-out": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6M8 11h6"/>',
  locate: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.4 5.7 12 3z"/>',
  "hard-drive": '<path d="M4.5 5h15l2.2 8.5v4A1.5 1.5 0 0 1 20.2 19H3.8a1.5 1.5 0 0 1-1.5-1.5v-4z"/><path d="M2.5 13.5h19"/><circle cx="17" cy="16.2" r="0.8" fill="currentColor" stroke="none"/>',
  monitor:
    '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8.5 21h7M12 17v4"/>',
  sunrise:
    '<path d="M12 3v4M5.6 8.6l2 2M18.4 8.6l-2 2M2.5 18h19M6.5 18a5.5 5.5 0 0 1 11 0M3 14.5h2M19 14.5h2"/>',
};

export function icon(name, size = 18, className = "") {
  const body = ICONS[name] || ICONS.file;
  return `<svg class="ico${className ? " " + className : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function iconSvg(name, className = "") {
  const body = ICONS[name] || ICONS.file;
  return `<svg class="ico${className ? " " + className : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}
