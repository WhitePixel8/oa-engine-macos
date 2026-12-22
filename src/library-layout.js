import {currentLanguage, onLanguageChange} from "./i18n.js";

const labels = {
  en: ["Library", "Genres", "Set list", "Player", "Analysis", "Tracks only", "Restore"],
  ru: ["Библиотека", "Жанры", "Состав сета", "Плеер", "Анализ", "Только треки", "Вернуть панели"],
  de: ["Bibliothek", "Genres", "Setliste", "Player", "Analyse", "Nur Titel", "Zurück"],
  es: ["Biblioteca", "Géneros", "Lista del set", "Reproductor", "Análisis", "Solo pistas", "Restaurar"],
  fr: ["Bibliothèque", "Genres", "Liste du set", "Lecteur", "Analyse", "Pistes seules", "Rétablir"],
  it: ["Libreria", "Generi", "Scaletta", "Lettore", "Analisi", "Solo tracce", "Ripristina"],
  pt: ["Biblioteca", "Gêneros", "Lista do set", "Leitor", "Análise", "Só faixas", "Restaurar"],
  zh: ["资料库", "流派", "曲目列表", "播放器", "分析", "仅曲目", "恢复"],
  ja: ["ライブラリ", "ジャンル", "セットリスト", "プレーヤー", "解析", "曲のみ", "元に戻す"],
  ko: ["라이브러리", "장르", "세트 목록", "플레이어", "분석", "트랙만", "복원"]
};
const icons = [
  "M2 3H18V17H2Z M7 3V17",
  "M4 15V9M10 15V4M16 15V7",
  "M3 5H4M8 5H17M3 10H4M8 10H17M3 15H4M8 15H17",
  "M6 4L16 10L6 16Z",
  "M2 3H18V17H2Z M13 3V17",
  "M7 3H3V7M13 3H17V7M7 17H3V13M13 17H17V13",
  "M3 7H7V3M17 7H13V3M3 13H7V17M17 13H13V17"
];
const controls = ["library-shelf", "genre-overview", "set-contents", "player-dock", "workflow-panel", "track-shell"];

export function initLibraryLayout(redraw) {
  const host = document.getElementById("layout-controls");
  const workspace = document.querySelector(".workspace");
  const menu = document.getElementById("mobile-menu");
  const body = document.body;
  const prefs = {};
  let focus = false, activeSet = null;
  const buttons = controls.map((id, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.panel = id;
    button.setAttribute("aria-controls", id);
    button.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path/></svg><span></span>';
    button.addEventListener("click", () => {
      if (i === 5) focus = !focus;
      else if (i === 0) { menu.click(); return; }
      else {
        const key = prefKey(i);
        prefs[key] = button.getAttribute("aria-pressed") !== "true";
        focus = false;
      }
      apply();
    });
    host.append(button);
    return button;
  });
  const prefKey = i => i === 1 && activeSet ? "setGenres" : controls[i];
  const visible = i => prefs[prefKey(i)] ?? (i === 2 ? !!activeSet?.libraryEntries?.length : i !== 1 || !activeSet);
  function apply() {
    const words = labels[currentLanguage()] || labels.en;
    const shown = [!workspace.classList.contains("shelf-collapsed"), visible(1), visible(2), visible(3), visible(4)];
    if (focus) shown.fill(false);
    body.classList.toggle("tracks-only", focus);
    body.classList.toggle("set-view", !!activeSet);
    body.classList.toggle("hide-overview", !shown[1]);
    body.classList.toggle("hide-set-list", !shown[2]);
    body.classList.toggle("hide-player", !shown[3]);
    body.classList.toggle("hide-analysis", !shown[4]);
    menu.setAttribute("aria-expanded", String(shown[0]));
    buttons.forEach((button, i) => {
      const label = i === 5 && focus ? 6 : i;
      button.hidden = i === 2 && !activeSet;
      button.title = words[label];
      button.setAttribute("aria-label", words[label]);
      button.setAttribute("aria-pressed", String(i === 5 ? focus : shown[i]));
      button.querySelector("path").setAttribute("d", icons[label]);
      button.querySelector("span").textContent = words[label];
    });
    requestAnimationFrame(redraw);
  }
  menu.addEventListener("click", () => { focus = false; apply(); });
  onLanguageChange(apply);
  apply();
  return playlist => {
    if (activeSet === playlist) return;
    activeSet = playlist;
    const title = document.getElementById("active-set-title");
    title.textContent = playlist?.name || "";
    title.title = title.textContent;
    apply();
  };
}
