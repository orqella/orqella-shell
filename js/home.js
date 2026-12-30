(function (global) {
  "use strict";

  // First run and Home share the same starting points. Available versions
  // and permissions still come from the selected machine's catalog.
  const suggestions = [
    { id: "system", name: "System", text: "Recommended first app: see live CPU and memory with metrics access alone.", phone: "Check your computer from your phone" },
    { id: "feed", name: "Feed", text: "Bring your favorite blogs, videos and news into one personal feed.", phone: "Read your feed on your phone" },
    { id: "files", name: "Files", text: "Browse your folders and stream music or movies from your computer.", phone: "Stream to your phone" },
  ];

  const paths = {
    dashboard: "M3 3h7v8H3zM14 3h7v4h-7zM3 15h7v6H3zM14 11h7v10h-7z",
    feed: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M7 9h10M7 13h10M7 17h6",
    files: "M3 6h7l2 2h9v12H3zM3 11h18",
    system: "M3 4h18v16H3zM7 15v-3M12 15V9M17 15v-5",
    search: "M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5",
    build: "M12 2Q12 12 2 12 12 12 12 22 12 12 22 12 12 12 12 2M4 2v4M2 4h4",
    add: "M4 12h16M12 4v16",
    star: "M12 2l3 6.5 7 1-5 5 1.3 7-6.3-3.4L5.7 21.5l1.3-7-5-5 7-1Z",
    devices: "M4 16H2V4h15v4M6 20h5M14 10h8v11h-8z",
    box: "M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10",
    refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  };
  function icon(key) {
    return `<svg class="eco-icon" width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
  }

  // Local, decorative linework. No module frames or external images on startup.
  const repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join("");
  const patterns = [
    repeat(12, i => `<path d="M0 ${49+i*4} Q48 ${30+i*6} 82 ${40+i*3} T160 ${11+i*4} T220 50"/>`),
    repeat(12, i => `<ellipse cx="137" cy="10" rx="${20+i*7}" ry="${12+i*6}" transform="rotate(-29 137 10)"/>`),
    repeat(36, i => {
      const height = 6 + Math.round(Math.abs(Math.sin(i*.51) * Math.cos(i*.12) * 64));
      return `<path d="M${i*6} ${43-height/2}v${height}" stroke-width="2.7"/>`;
    }),
  ];
  function art(index) {
    return `<svg class="eco-art" viewBox="0 0 200 85" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${patterns[index % patterns.length]}</svg>`;
  }

  function tone(id) {
    const known = { feed: "amber", files: "blue", system: "green", "agent-harness": "violet", terminal: "green" };
    if (Object.hasOwn(known, id)) return known[id];
    let hash = 0;
    for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return ["blue", "green", "amber", "violet", "orange"][hash % 5];
  }

  function starters(installed) {
    return `<div class="eco-cards eco-starters">${suggestions.map(({ id, name, text }, i) => {
      const action = installed ? `id="try${name}"` : `data-browse-apps="${name}"`;
      const label = installed ? `${installed(id) ? "Open" : "Find"} ${name}` : "View in catalog";
      return `<button type="button" class="eco-feature tone-${tone(id)}" ${action}>
        ${art(i)}${icon(id)}<strong>${name}</strong><span>${text}</span>
        <b>${label} <span aria-hidden="true">→</span></b>
      </button>`;
    }).join("")}</div>`;
  }

  function directSettings(selectView) {
    selectView("settings", "access");
    const section = document.getElementById("directSettings");
    const heading = section.querySelector("h2");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  }

  global.OrqellaHome = { suggestions, starters, icon, art, tone, directSettings };
})(window);
