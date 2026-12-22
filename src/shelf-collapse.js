// Sidebar sections (track list, genres, sets) fold and unfold when their heading is clicked; the state is remembered.
const STORAGE_KEY = "oa-shelf-collapsed";

function readCollapsed() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return new Set(Array.isArray(stored) ? stored : []);
  } catch {
    return new Set();
  }
}

function build() {
  const collapsed = readCollapsed();
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...collapsed])); } catch { /* private window */ } };
  document.querySelectorAll(".shelf-scroll > .shelf-heading").forEach((heading, index) => {
    const section = heading.nextElementSibling;
    if (!section || section.tagName !== "NAV") return;
    const key = section.id || section.getAttribute("aria-label") || String(index);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "shelf-toggle";
    toggle.setAttribute("aria-label", "Свернуть или развернуть раздел");
    toggle.title = "Свернуть или развернуть раздел";
    toggle.innerHTML = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg>';
    heading.prepend(toggle);
    heading.classList.add("is-foldable");
    const apply = () => {
      const isCollapsed = collapsed.has(key);
      section.hidden = isCollapsed;
      heading.classList.toggle("is-collapsed", isCollapsed);
      toggle.setAttribute("aria-expanded", String(!isCollapsed));
    };
    const flip = () => {
      if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
      save();
      apply();
    };
    heading.addEventListener("click", (event) => {
      if (event.target.closest("button:not(.shelf-toggle)")) return; // the "+" of the sets heading and other action buttons keep their own job
      flip();
    });
    apply();
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build, { once: true });
else build();
