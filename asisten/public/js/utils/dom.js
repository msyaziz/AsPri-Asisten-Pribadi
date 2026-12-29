/**
 * Helper DOM aman (anti-XSS): tidak menggunakan innerHTML dengan data pengguna.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Buat elemen HTML dengan atribut, listener, dan anak aman.
 * @param {string} tag
 * @param {object} [attrs]
 * @param {...(Node|string|number|null|undefined|false)} children
 * @returns {HTMLElement}
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);

  if (attrs && typeof attrs === 'object') {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === null || val === undefined || val === false) continue;
      if (key === 'className' || key === 'class') {
        node.className = String(val);
      } else if (key === 'text') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key === 'style' && typeof val === 'object') {
        for (const [sk, sv] of Object.entries(val)) {
          if (sv !== undefined && sv !== null) node.style.setProperty(sk, String(sv));
        }
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }

  appendChildren(node, children);
  return node;
}

/**
 * Tambahkan anak ke parent dengan mengabaikan null/false/undefined.
 * @param {Node} parent
 * @param {Array} children
 */
export function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

/**
 * Buat elemen SVG <use> merujuk sprite ikon di index.html.
 * @param {string} name Nama ikon tanpa prefix `i-` (contoh: 'grid', 'plus', 'wallet')
 * @param {number} [size=16]
 * @param {string} [color]
 * @returns {SVGSVGElement}
 */
export function icon(name, size = 16, color = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  if (color) svg.style.color = color;
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

/**
 * Buat komponen icon-chip baku (32 atau 40, R8).
 * @param {string} iconName
 * @param {{ size?: 32|40, iconSize?: number, bg: string, color: string }} opts
 * @returns {HTMLElement}
 */
export function iconChip(iconName, { size = 40, iconSize, bg, color }) {
  const iSize = iconSize || (size === 32 ? 16 : 20);
  return el(
    'span',
    {
      className: size === 32 ? 'icon-chip icon-chip-sm' : 'icon-chip',
      style: { backgroundColor: bg },
    },
    icon(iconName, iSize, color)
  );
}
