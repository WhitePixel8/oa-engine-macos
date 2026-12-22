import { currentLanguage, onLanguageChange } from "./i18n.js";

// Group titles have no gesture. Only list actions handled by the app.
export const shortcuts = [
  ["", "Library & sets", "Библиотека и сеты"],
  ["/", "Open search, even with the top panel hidden", "Открыть поиск, даже если верхняя панель скрыта"],
  ["Space", "Play or pause outside fields, buttons and dialogs", "Воспроизведение или пауза вне полей, кнопок и диалогов"],
  ["Shift + Click", "Mark or unmark a range using checkboxes in Library or Tags", "Отметить или снять диапазон флажков в библиотеке или тегах"],
  ["Right click", "Open the track menu", "Открыть меню трека"],
  ["Shift + F10 / Menu", "Open the focused track’s menu", "Открыть меню трека в фокусе"],
  ["Delete", "Remove checked tracks from the library", "Удалить отмеченные треки из библиотеки"],
  ["1 – 4", "Choose a suggestion in the genre editor outside the search field", "Выбрать вариант в редакторе жанра вне поля поиска"],
  ["Esc", "Clear genre search or close a menu, editor or dialog", "Очистить поиск жанра или закрыть меню, редактор, окно"],
  ["Double click", "Play a file in a DJ library folder", "Воспроизвести файл в папке диджейской базы"],
  ["Drag", "Drop music into the library or reorder tracks in a set preview", "Добавить музыку в библиотеку или изменить порядок треков в предпросмотре сета"],
  ["Enter / Space", "Toggle a focused key or group on the key wheel. The center clears it", "Выбрать тональность или группу на круге. Центр сбрасывает выбор"],
  ["", "Player & waveform", "Плеер и звуковая волна"],
  ["Wheel", "Zoom in or out on the detailed player waveform", "Приблизить или отдалить детальную волну плеера"],
  ["Double click", "Fit the entire track in the player waveform", "Показать весь трек на волне плеера"],
  ["Click / Drag", "Seek on the waveform. Drag the enlarged wave under the playhead", "Перемотать трек. При увеличении двигать волну под указателем позиции"],
  ["← →", "Seek by 2% on a focused library waveform", "На волне трека в таблице перейти на 2% назад или вперёд"],
  ["Home / End", "Go to the start or end on a focused library waveform", "На волне в таблице перейти в начало или конец трека"],
  ["Click", "Jump to a Hot Cue or to the start of a phrase", "Перейти к точке Hot Cue или к началу фразы"],
  ["Loop", "Repeat the current phrase. Click again to stop looping", "Зациклить текущую фразу. Повторный клик отключает цикл"],
  ["Quantize", "Snap waveform seeks to the beat grid using the selected step", "Привязать переходы на волне к сетке с выбранным шагом"],
  ["Double click", "Freeze or resume the live spectrum in the player", "Остановить или продолжить движение спектра плеера"],
  ["", "Track spectrum", "Спектр трека"],
  ["Hover", "Inspect time, frequency and level. Hover over either scale for help", "Узнать время, частоту и уровень. Навести на шкалу для пояснений"],
  ["Ctrl + Wheel", "Zoom both axes at the pointer", "Изменить масштаб обеих осей у курсора"],
  ["Wheel / Shift + Wheel", "Scroll vertically or horizontally when zoomed in", "Прокрутить увеличенный спектр по вертикали или горизонтали"],
  ["Drag", "Pan the enlarged spectrum. Drag the window edge to resize", "Перемещать увеличенный спектр. Потянуть край окна для изменения размера"],
  ["− / +", "Zoom both axes, time or frequency separately. Fit resets the view", "Изменить общий масштаб, время или частоту отдельно. «Вписать» сбрасывает масштаб"],
  ["", "Columns & panels", "Колонки и панели"],
  ["Drag", "Move a dialog by its title or resize it from the lower-right corner", "Переместить окно за заголовок или изменить размер за правый нижний угол"],
  ["Click", "Sort using a header with arrows. Use the top-right controls to hide panels or show tracks only", "Сортировать по заголовку со стрелками. Кнопки справа вверху скрывают панели или оставляют только треки"],
  ["Right click", "Choose visible columns on the table header", "Выбрать видимые колонки в меню заголовка таблицы"],
  ["Drag", "Move a header to reorder columns. Pull its edge to resize", "Перетащить заголовок для смены порядка, край — для изменения ширины"],
  ["Shift + ← →", "Move a focused library column header", "Переместить колонку библиотеки, когда фокус на заголовке"],
  ["← → / Shift + ← →", "Resize a focused column edge or analysis divider. Shift takes larger steps", "Изменить ширину на границе колонки или панели анализа. Shift увеличивает шаг"],
  ["", "MP3 tags", "Теги MP3"],
  ["Click / Enter / F2", "Edit a writable cell", "Начать редактирование доступной ячейки"],
  ["Enter / Esc", "Accept or cancel the cell edit. Save writes changes to files", "Принять или отменить ввод в ячейке. Запись в файлы происходит при сохранении"],
  ["Tab / Shift + Tab", "Accept and move to the next or previous cell", "Принять ввод и перейти к следующей или предыдущей ячейке"],
  ["Drag", "Select a rectangle of cells", "Выделить прямоугольник ячеек"],
  ["Delete / Backspace", "Mark selected tag values for removal outside the text editor", "Пометить выделенные значения тегов на удаление вне поля ввода"],
  ["Mod + Z", "Undo a pending tag edit outside the text editor", "Отменить последнюю несохранённую правку тегов вне поля ввода"],
  ["", "Settings & audio comparison", "Настройки и сравнение звука"],
  ["↑ ↓ ← →", "Switch focused settings tabs. Use ↑ ↓ in the comparison menu", "Перейти на другую вкладку настроек. В меню сравнения работают ↑ ↓"],
  ["Wheel", "Adjust a size slider in Settings → View", "Изменить масштаб над ползунком в настройках вида"],
  ["Enter / Esc", "Accept or revert a size value. Enter also applies the DJ library path", "Принять или отменить ввод масштаба. Enter также применяет путь к базе"],
  ["Drag", "Drop files, a genre or a set into Ultimate Audio Enhancer", "Перетащить файлы, жанр или сет в Ultimate Audio Enhancer"],
  ["Hover", "Inspect A/B waveform levels or a frequency band in the comparison spectrum", "Посмотреть уровни на волнах A/B или частотную полосу на спектре сравнения"],
  ["Click", "Seek on either A/B waveform", "Перейти к нужному месту на любой из волн A/B"],
  ["Double click", "Reset a glass slider or center the A/B comparison fader", "Сбросить ползунок прозрачности или вернуть фейдер сравнения A/B в центр"]
];
const ruKeys = {Click:"Клик", "Right click":"Правый клик", "Double click":"Двойной клик", Drag:"Перетаскивание", Wheel:"Колесо", Hover:"Наведение", Space:"Пробел"};
export function initShortcuts() {
  const tab = document.getElementById("settings-tab-shortcuts");
  const field = document.getElementById("shortcut-search");
  const list = document.getElementById("shortcut-list");
  const mac = /Mac/.test(navigator.platform);
  const filter = () => {
    const query = field.value.trim().toLowerCase().replace(/\s*\+\s*/g, "+");
    let count = 0;
    for (const group of list.children) {
      let visible = 0;
      for (const row of group.querySelectorAll(".shortcut-row")) {
        row.hidden = ![group.firstChild.textContent, row.firstChild.textContent, row.lastChild.textContent, row.dataset.alias].join(" ").toLowerCase().replace(/\s*\+\s*/g, "+").includes(query);
        if (!row.hidden) visible++;
      }
      group.hidden = !visible;
      count += visible;
    }
    document.getElementById("shortcut-count").textContent = String(count);
    list.parentElement.scrollTop = 0;
  };
  function render() {
    const ru = currentLanguage() === "ru";
    tab.textContent = ru ? "Горячие клавиши" : "Shortcuts";
    field.placeholder = ru ? "Поиск по клавише, жесту или действию" : "Search keys, gestures or actions";
    field.setAttribute("aria-label", field.placeholder);
    list.replaceChildren();
    let group;
    for (const [key,en,rus] of shortcuts) {
      const text = ru ? rus : en;
      if (!key) {
        group = document.createElement("section");
        group.className = "shortcut-group";
        group.append(document.createElement("h3"));
        group.firstChild.textContent = text;
        list.append(group);
        continue;
      }
      const row = document.createElement("div");
      row.className = "shortcut-row";
      row.dataset.alias = key.replace("Mod", mac ? "Command Cmd" : "Ctrl");
      const cap = document.createElement("kbd");
      cap.textContent = key.replace("Mod", mac ? "⌘" : "Ctrl").replace(/Right click|Double click|Click|Drag|Wheel|Hover|Space/g, value => ru ? ruKeys[value] : value);
      const action = document.createElement("span");
      action.textContent = text;
      row.append(cap,action);
      group.append(row);
    }
    filter();
  }
  field.addEventListener("input", filter);
  onLanguageChange(render);
  render();
}
