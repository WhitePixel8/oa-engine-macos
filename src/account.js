// Account: sign-up / sign-in by e-mail code (a window), the profile (a small animated card under the profile button), payment and guest keys,
// and the lock that blurs the program until there is a subscription. The page never holds a token: the program's own server keeps the
// session (payment/agent.py). Nothing here changes the program while payment/app-config.json has "enforce": false, except the profile button.
let state = { enforced: false, signedIn: false };
let view = "login"; // login | register | reset | code (the sign-in window)
let pending = { email: "", password: "", mode: "register", devCode: "" }; // the password waits here only until the code is entered
let gate = null;          // the sign-in window
let card = null;          // the profile card
let pay = null;           // the payment window: methods, then the chosen one
let payStep = { name: "methods", provider: null, checkout: null, sent: null };
let payPlan = null;       // what is being bought: the subscription (null) or the author's genre pack
let lockNotice = null;
let gateKey = "";
let cardKey = "";
let autoOpened = false;
let wasLocked = false;
let toastFn = () => {};

export const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "class") node.className = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
};

export async function api(method, path, body) {
  const response = await fetch("/api/account/" + path, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
  return data;
}

export const accountState = () => state;
const isActive = () => Boolean(state.account?.active);
const isLocked = () => state.enforced && !isActive();
const formatDate = (seconds) => new Date(seconds * 1000).toLocaleDateString(document.documentElement.lang || undefined, { year: "numeric", month: "long", day: "numeric" });
const money = (plan) => (plan.currency === "USD" ? "$" + plan.price : plan.price + " " + plan.currency);

function field(id, label, attrs) {
  return el("label", { class: "dialog-field" }, el("span", {}, label), el("input", { id, autocomplete: "off", spellcheck: "false", ...attrs }));
}

// the error line of whichever account surface is open
const surface = () => (pay?.open ? pay : card?.classList.contains("is-open") ? card : gate?.open ? gate : null);

function showError(message) {
  const line = surface()?.querySelector(".account-error");
  if (line) line.textContent = message || "";
  else if (message) toastFn(message, "warning");
}

async function run(button, task) {
  button.disabled = true;
  showError("");
  try {
    await task();
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
  }
}

// ---- the sign-in window: e-mail + password first; sign-up and "forgot password" go through an e-mailed code ---------------------------
const EYE = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z"/><circle cx="10" cy="10" r="2.4"/></svg>';
const EYE_OFF = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z"/><circle cx="10" cy="10" r="2.4"/><path d="m3 3 14 14"/></svg>';
const COPY = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 7h9v10H7zM4 13V3h9"/></svg>';
const PASTE = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h8v13H6zM8 3h4v2H8zM8.5 9h3m-3 3h3"/></svg>';

const iconButton = (label, svg, onclick) => {
  const button = el("button", { class: "button-icon small-icon password-tool", type: "button", "aria-label": label, title: label, onclick });
  button.innerHTML = svg;
  return button;
};

// A password field with "show", "copy" and "paste": a hidden password cannot be copied with Ctrl+C (browsers forbid it), so the copy
// button reads the value itself; paste falls back to a hint when the window may not read the clipboard.
function passwordField(id, label, autocomplete) {
  const input = el("input", { id, type: "password", autocomplete, spellcheck: "false", autocapitalize: "off" });
  const eye = iconButton("Показать пароль", EYE, () => {
    const shown = input.type === "text";
    input.type = shown ? "password" : "text";
    eye.innerHTML = shown ? EYE : EYE_OFF;
    eye.setAttribute("aria-label", shown ? "Показать пароль" : "Скрыть пароль");
    eye.title = eye.getAttribute("aria-label");
    input.focus();
  });
  const copy = iconButton("Скопировать пароль", COPY, async () => {
    if (!input.value) return;
    try {
      await navigator.clipboard.writeText(input.value);
      toastFn("Пароль скопирован.");
    } catch {
      showError("Не удалось скопировать: нажмите на глаз, выделите пароль и нажмите Ctrl+C.");
    }
  });
  const paste = iconButton("Вставить пароль", PASTE, async () => {
    try {
      const text = (await navigator.clipboard.readText()).replace(/[\r\n]+$/, "");
      if (text) input.value = text;
      input.focus();
    } catch {
      input.focus();
      showError("Нажмите Ctrl+V, чтобы вставить пароль.");
    }
  });
  return el("label", { class: "dialog-field password-field" }, el("span", {}, label), el("span", { class: "password-box" }, input, eye, copy, paste));
}

const value = (form, id) => form.querySelector("#" + id)?.value ?? "";

function loginView() {
  const email = field("account-email", "Почта", { type: "email", placeholder: "name@mail.com", inputmode: "email", autocomplete: "username", value: pending.email || "" });
  const password = passwordField("account-password", "Пароль", "current-password");
  const enter = el("button", { class: "button button-tape account-main", type: "submit" }, "Войти");
  const forgot = el("button", { class: "text-button", type: "button", onclick: () => { pending.email = value(form, "account-email").trim(); view = "reset"; renderGate(true); } }, "Забыли пароль?");
  const register = el("button", { class: "button button-outline account-main", type: "button", onclick: () => { pending.email = value(form, "account-email").trim(); view = "register"; renderGate(true); } }, "Зарегистрироваться");
  const form = el("form", { class: "account-form" }, email, password, el("div", { class: "account-row" }, forgot), enter, el("p", { class: "account-error", role: "alert" }),
    el("div", { class: "account-divider" }, el("span", {}, "Нет аккаунта?")), register);
  if (!state.enforced) form.prepend(el("p", { class: "source-note account-optional" }, "Вход в аккаунт пока необязателен: программа работает и без него."));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(enter, async () => {
      state = await api("POST", "password-login", { email: value(form, "account-email").trim(), password: value(form, "account-password") });
      pending = { email: "", password: "", mode: "register", devCode: "" };
      gate?.close();
      render();
      openCard();
    });
  });
  return { title: "Вход", body: form, focus: pending.email ? "#account-password" : "#account-email" };
}

// sign-up and "forgot password" are the same steps: e-mail + the password to use, then the code that proves the address
function registerView(mode) {
  const email = field("account-email", "Почта", { type: "email", placeholder: "name@mail.com", inputmode: "email", autocomplete: "username", value: pending.email || "" });
  const password = passwordField("account-password", mode === "reset" ? "Новый пароль" : "Пароль", "new-password");
  const send = el("button", { class: "button button-tape account-main", type: "submit" }, "Получить код");
  const back = el("button", { class: "text-button", type: "button", onclick: () => { pending.email = value(form, "account-email").trim(); view = "login"; renderGate(true); } },
    mode === "reset" ? "Вспомнили пароль? Войти" : "Уже есть аккаунт? Войти");
  const form = el("form", { class: "account-form" },
    el("p", { class: "source-note" }, mode === "reset"
      ? "Введите почту и новый пароль. Мы пришлём код: после него новый пароль заменит старый."
      : "Пароль: от 8 символов. Мы пришлём код, чтобы подтвердить почту."),
    email, password, send, el("p", { class: "account-error", role: "alert" }), el("div", { class: "account-row is-center" }, back));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const address = value(form, "account-email").trim();
    const secret = value(form, "account-password");
    if (secret.length < 8) {
      showError("Пароль: от 8 символов.");
      return;
    }
    void run(send, async () => {
      const result = await api("POST", "request-code", { email: address });
      pending = { email: address, password: secret, mode, devCode: result.devCode || "" };
      view = "code";
      renderGate(true);
    });
  });
  return { title: mode === "reset" ? "Новый пароль" : "Регистрация", body: form, focus: pending.email ? "#account-password" : "#account-email" };
}

function codeView() {
  const input = field("account-code", "Код из письма", { inputmode: "numeric", maxlength: "6", placeholder: "000000", autocomplete: "one-time-code" });
  const enter = el("button", { class: "button button-tape account-main", type: "submit" }, pending.mode === "reset" ? "Сохранить пароль и войти" : "Создать аккаунт");
  const back = el("button", { class: "text-button", type: "button", onclick: () => { view = pending.mode; renderGate(true); } }, "Изменить почту");
  const again = el("button", { class: "text-button", type: "button" }, "Отправить код ещё раз");
  again.addEventListener("click", () => void run(again, async () => {
    const result = await api("POST", "request-code", { email: pending.email });
    pending.devCode = result.devCode || "";
    renderGate(true);
  }));
  const dev = pending.devCode
    ? el("div", { class: "account-dev" }, el("span", {}, "Почтовый сервер не подключён, поэтому код показан здесь:"), el("strong", {}, pending.devCode),
      el("button", { class: "button button-quiet", type: "button", onclick: () => { input.querySelector("input").value = pending.devCode; } }, "Подставить"))
    : null;
  const form = el("form", { class: "account-form" },
    el("p", { class: "source-note" }, "Код отправлен на", " ", el("strong", {}, pending.email)), input, dev, enter,
    el("p", { class: "account-error", role: "alert" }), el("div", { class: "account-row is-center" }, again, back));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(enter, async () => {
      state = await api("POST", "verify", { email: pending.email, code: input.querySelector("input").value, password: pending.password });
      pending = { email: "", password: "", mode: "register", devCode: "" };
      view = "login";
      gate?.close();
      render();
      openCard(); // signed in: the profile card opens under the button
    });
  });
  return { title: "Введите код", body: form, focus: "#account-code" };
}

function ensureGate() {
  if (gate) return gate;
  gate = el("dialog", { class: "playlist-dialog account-gate", id: "account-gate", "aria-labelledby": "account-title" });
  // a closed window forgets the password typed for sign-up
  gate.addEventListener("close", () => { if (view !== "code") pending.password = ""; });
  document.body.append(gate);
  return gate;
}

function renderGate(force = false) {
  const dialog = ensureGate();
  const key = JSON.stringify([view, state.enforced, pending.email, pending.mode, pending.devCode]);
  if (dialog.open && key === gateKey && !force) return;
  gateKey = key;
  const screen = view === "code" ? codeView() : view === "register" || view === "reset" ? registerView(view) : loginView();
  const close = el("button", { class: "button-icon", type: "button", "aria-label": "Закрыть", onclick: () => dialog.close() }, el("span", { "aria-hidden": "true" }, "×"));
  dialog.replaceChildren(el("div", { class: "dialog-shell" },
    el("div", { class: "dialog-heading" }, el("div", { class: "account-brand" }, el("img", { src: "/oa-logo.png", alt: "", draggable: "false" }), el("h2", { id: "account-title" }, screen.title)), close),
    screen.body));
  if (!dialog.open) dialog.showModal();
  dialog.querySelector(screen.focus)?.focus();
}

// ---- the profile card ------------------------------------------------------------------------------------------------------------
function statusLine() {
  const account = state.account;
  if (!account) return null;
  if (account.lifetime) return el("p", { class: "account-status is-active" }, "Подписка без срока.");
  if (account.active) return el("p", { class: "account-status is-active" }, "Подписка активна до", " ", el("strong", {}, formatDate(account.paidUntil)), " · ", "осталось дней:", " ", el("strong", {}, String(account.daysLeft)));
  return el("p", { class: "account-status" }, "Подписка не активна.");
}

function keyForm(id = "account-key") {
  const input = field(id, "Гостевой ключ", { placeholder: "OAE-XXXX-XXXX-XXXX" });
  const activate = el("button", { class: "button button-outline", type: "submit" }, "Активировать");
  const form = el("form", { class: "account-form" }, input, activate);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(activate, async () => {
      state = await api("POST", "redeem", { key: input.querySelector("input").value });
      toastFn("Ключ активирован. Доступ открыт.");
      render();
    });
  });
  return form;
}

// ---- paying: the button in the profile opens the list of methods; a chosen method leads to the payment page --------------------------
const ICONS = {
  card: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 10h19M6 15h4"/></svg>',
  crypto: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 7.5v9m0-9h3.6a2.2 2.2 0 0 1 0 4.4H9.5m0 0h4.2a2.3 2.3 0 0 1 0 4.6H9.5M11.5 6v1.5m2-1.5v1.5m-2 9v1.5m2-1.5v1.5"/></svg>',
  paypal: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 20.5 9.6 5.5h5.2a3.9 3.9 0 0 1 0 7.8H11M6 20.5l.8-5h3.4"/></svg>',
  telegram: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.5 3.5 2.8 10.7l5.4 2 1.9 6 3-3.6 4.6 3.4z"/><path d="m8.2 12.7 9.4-6.4-6.8 7.7"/></svg>',
  test: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 3h5M10.8 3v6.2L5.6 18a2 2 0 0 0 1.7 3h9.4a2 2 0 0 0 1.7-3l-5.2-8.8V3M8 15h8"/></svg>'
};
const iconNode = (name) => { const node = el("span", { class: "pay-icon", "aria-hidden": "true" }); node.innerHTML = ICONS[name] || ICONS.card; return node; };

function ensurePay() {
  if (pay) return pay;
  pay = el("dialog", { class: "playlist-dialog account-pay", id: "account-pay", "aria-labelledby": "pay-title" });
  document.body.append(pay);
  return pay;
}

function summary(plan) {
  return el("div", { class: "pay-summary" }, el("div", {}, el("strong", {}, plan.title), el("small", {}, plan.days ? "подписка на программу" : "разовая покупка")), el("span", { class: "account-price" }, money(plan)));
}

function methodsStep(plan) {
  const list = (state.providers ?? []).map((provider) => {
    const button = el("button", { class: "pay-method", type: "button" }, iconNode(provider.icon),
      el("span", { class: "pay-method-text" }, el("strong", {}, provider.title), provider.subtitle ? el("small", {}, provider.subtitle) : null), el("span", { class: "pay-arrow", "aria-hidden": "true" }, "›"));
    button.addEventListener("click", () => void run(button, async () => {
      payStep = { name: "method", provider, checkout: await api("POST", "checkout", { plan: plan.id, provider: provider.name }), sent: null, notified: false };
      renderPay();
    }));
    return button;
  });
  return { title: "Способ оплаты", body: el("div", { class: "account-form" }, summary(plan), el("p", { class: "source-note" }, "Выберите, чем оплатить."),
    el("div", { class: "pay-methods" }, ...list), el("p", { class: "account-error", role: "alert" })) };
}

function methodStep(plan) {
  const { provider, checkout } = payStep;
  const back = el("button", { class: "button button-quiet", type: "button", onclick: () => { payStep = { name: "methods", provider: null, checkout: null, sent: null }; renderPay(); } }, "Назад к способам");
  const blocks = [summary(plan)];
  if (checkout.kind === "test") {
    if (!payStep.sent) {
      const send = el("button", { class: "button button-tape", type: "button" }, "Оплатить", " ", money(plan));
      send.addEventListener("click", () => void run(send, async () => { payStep.sent = await api("POST", "test-pay", { plan: plan.id }); renderPay(); }));
      blocks.push(el("p", { class: "source-note" }, checkout.text), send);
    } else {
      const sent = payStep.sent;
      blocks.push(el("div", { class: "account-sent", role: "status" }, el("p", { class: "source-note" }, "Ключ отправлен на", " ", el("strong", {}, sent.email), ". ", "Введите его ниже.")));
      if (sent.devKey) {
        blocks.push(el("div", { class: "account-dev" }, el("span", {}, "Почтовый сервер не подключён, поэтому ключ показан здесь:"), el("strong", {}, sent.devKey),
          el("button", { class: "button button-quiet", type: "button", onclick: () => { const input = pay.querySelector("#pay-key"); if (input) { input.value = sent.devKey; input.focus(); } } }, "Подставить")));
      }
      blocks.push(keyForm("pay-key"));
    }
  } else if (checkout.kind === "crypto") {
    // USDT to the owner's wallet: the person pays in his own wallet app, then reports the transaction hash; days are added once the owner confirms it
    const copy = el("button", { class: "button button-quiet", type: "button" }, "Скопировать");
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(checkout.address); copy.textContent = "Скопировано"; } catch { /* the clipboard is blocked: the address is selectable */ }
    });
    const fact = (label, value) => el("div", { class: "pay-fact" }, el("small", {}, label), el("strong", {}, value));
    blocks.push(el("p", { class: "source-note" }, checkout.text),
      fact("Сумма", checkout.amount + " " + checkout.asset), fact("Сеть", checkout.network),
      el("div", { class: "pay-fact" }, el("small", {}, "Адрес кошелька"), el("code", { class: "pay-address" }, checkout.address), copy),
      fact("Код платежа", checkout.reference));
    if (payStep.notified) {
      const pack = !plan.days;
      blocks.push(el("div", { class: "account-sent", role: "status" }, el("p", { class: "source-note" }, payStep.notified === "paid"
        ? (pack ? "Оплата найдена. Модель автора загружена в программу." : "Оплата найдена. Подписка включена.")
        : (pack ? "Ждём подтверждения сети TRON (обычно 1–2 минуты). Потом нажмите «Загрузить модель» в окне данных."
          : "Ждём подтверждения сети TRON (обычно 1–2 минуты). Подписка включится сама, окно можно закрыть."))));
    } else {
      const hash = field("pay-tx", "Хэш транзакции", { placeholder: "0123abcd…", maxlength: "200" });
      const paid = el("button", { class: "button button-tape", type: "button" }, "Я оплатил");
      paid.addEventListener("click", () => void run(paid, async () => {
        const reply = await api("POST", "payment-notify", { reference: checkout.reference, txid: hash.querySelector("input").value });
        payStep.notified = reply.status === "paid" ? "paid" : true;
        if (reply.status === "paid" && !plan.days) await installAuthorPack();
        else if (reply.status === "paid") void refreshAccount();  // unlock the program now instead of on the next 20-second check
        renderPay();
      }));
      blocks.push(hash, paid);
    }
  } else if (checkout.kind === "contact") {
    if (checkout.text) blocks.push(el("p", { class: "source-note" }, checkout.text));
    if (checkout.address) blocks.push(el("p", {}, el("strong", {}, checkout.address)));
    if (checkout.url) blocks.push(el("a", { class: "button button-tape", href: checkout.url, target: "_blank", rel: "noopener" }, "Написать в Telegram"));
  } else if (checkout.kind === "placeholder") {
    // the spot where the browser/payment window will open once this method is connected
    blocks.push(el("div", { class: "pay-redirect" }, el("span", { class: "pay-spinner", "aria-hidden": "true" }), el("strong", {}, "Переход на страницу оплаты"), el("p", { class: "source-note" }, checkout.text)));
  } else {
    if (checkout.text) blocks.push(el("p", { class: "source-note" }, checkout.text));
    if (checkout.address) blocks.push(el("p", {}, el("strong", {}, checkout.address)));
    if (checkout.kind === "redirect" && checkout.url) blocks.push(el("a", { class: "button button-tape", href: checkout.url, target: "_blank", rel: "noopener" }, "Открыть страницу оплаты"));
  }
  blocks.push(el("p", { class: "account-error", role: "alert" }), el("div", { class: "account-foot" }, back));
  return { title: provider.title, body: el("div", { class: "account-form" }, ...blocks) };
}

function renderPay() {
  const dialog = ensurePay();
  const plan = payPlan || state.plans?.[0];
  if (!plan) return;
  const screen = payStep.name === "method" ? methodStep(plan) : methodsStep(plan);
  const close = el("button", { class: "button-icon", type: "button", "aria-label": "Закрыть", onclick: () => dialog.close() }, el("span", { "aria-hidden": "true" }, "×"));
  dialog.replaceChildren(el("div", { class: "dialog-shell" }, el("div", { class: "dialog-heading" }, el("div", {}, el("h2", { id: "pay-title" }, screen.title)), close), screen.body));
  if (!dialog.open) dialog.showModal();
  dialog.querySelector("#pay-key, .pay-method, .button-tape")?.focus({ preventScroll: true });
}

function openPay() {
  payStep = { name: "methods", provider: null, checkout: null, sent: null };
  payPlan = null;
  renderPay();
}

export async function installAuthorPack() {
  state = await api("POST", "pack-install");
  render();
}

export async function unloadAuthorPack() {
  await api("POST", "pack-unload");
  state = { ...state, packInstalled: false };
  render();
}

function paymentBlock() {
  const plan = state.plans?.[0];
  if (!plan || !(state.providers ?? []).length) return el("p", { class: "source-note" }, "Способы оплаты пока не настроены. Введите гостевой ключ.");
  const buy = el("button", { class: "button button-tape", type: "button" }, isActive() ? "Продлить подписку" : "Купить подписку", " · ", money(plan));
  buy.addEventListener("click", openPay);
  return el("div", { class: "account-plan" }, el("div", {}, el("strong", {}, plan.title), el("small", {}, "подписка на программу")), el("span", { class: "account-price" }, money(plan)), buy);
}

// the profile photo is made small here: a 128 px square JPEG of a few kilobytes, so it costs nothing to keep and send
async function smallPhoto(file) {
  const picture = await createImageBitmap(file).catch(() => { throw new Error("Не удалось открыть картинку."); });
  const side = 128;
  const canvas = Object.assign(document.createElement("canvas"), { width: side, height: side });
  const crop = Math.min(picture.width, picture.height);
  canvas.getContext("2d").drawImage(picture, (picture.width - crop) / 2, (picture.height - crop) / 2, crop, crop, 0, 0, side, side);
  for (const quality of [0.82, 0.7, 0.55, 0.4]) {
    const data = canvas.toDataURL("image/jpeg", quality);
    if (data.length <= 38000) return data;
  }
  throw new Error("Картинка слишком сложная, выберите другую.");
}

function cardBody() {
  const account = state.account;
  const initial = (account?.email || "?").trim().charAt(0).toUpperCase();
  const picker = el("input", { type: "file", accept: "image/*", hidden: "" });
  picker.addEventListener("change", () => void run(photo, async () => {
    const file = picker.files?.[0];
    if (file) state = await api("POST", "avatar", { avatar: await smallPhoto(file) });
    renderCard(true);
    renderAccountButton();
  }));
  const photo = el("button", { class: "account-avatar", type: "button", title: "Сменить фото", "aria-label": "Сменить фото профиля", onclick: () => picker.click() },
    account?.avatar ? el("img", { src: account.avatar, alt: "" }) : initial);
  const removePhoto = account?.avatar ? el("button", { class: "account-photo-remove", type: "button", title: "Убрать фото", "aria-label": "Убрать фото" }, "✕") : null;
  removePhoto?.addEventListener("click", () => void run(removePhoto, async () => { state = await api("POST", "avatar", { avatar: "" }); renderCard(true); renderAccountButton(); }));
  const identity = el("div", { class: "account-id" }, el("span", { class: "account-photo" }, photo, removePhoto), picker,
    el("div", {}, el("strong", {}, account?.email || ""), state.installationId ? el("small", {}, "ID · " + state.installationId) : "", el("small", {}, isActive() ? "подписка активна" : "нет подписки")));
  const settings = el("button", { class: "button button-quiet", type: "button", onclick: () => { closeCard(); document.getElementById("open-app-settings")?.click(); } }, "Настройки программы");
  const logout = el("button", { class: "button button-quiet", type: "button" }, "Выйти из аккаунта");
  logout.addEventListener("click", () => void run(logout, async () => {
    state = await api("POST", "logout");
    autoOpened = false;
    closeCard();
    render();
  }));
  return [identity, statusLine(),
    isActive() ? null : el("p", { class: "source-note" }, "Доступ открывается подпиской или гостевым ключом."),
    paymentBlock(), keyForm(), el("p", { class: "account-error", role: "alert" }),
    el("div", { class: "account-foot" }, isLocked() ? el("span", {}) : settings, logout)];
}

function ensureCard() {
  if (card) return card;
  card = el("div", { class: "account-card", id: "account-card", role: "dialog", "aria-label": "Профиль" });
  document.body.append(card);
  // a click anywhere else, or Escape, folds the card away
  document.addEventListener("pointerdown", (event) => {
    if (card.classList.contains("is-open") && !card.contains(event.target) && !event.target.closest?.("#open-account")) closeCard();
  }, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && card.classList.contains("is-open")) closeCard(); });
  window.addEventListener("resize", placeCard);
  return card;
}

function placeCard() {
  const button = document.getElementById("open-account");
  if (!card || !button) return;
  const rect = button.getBoundingClientRect();
  card.style.top = Math.round(rect.bottom + 10) + "px";
  card.style.right = Math.max(10, Math.round(window.innerWidth - rect.right)) + "px";
  card.style.maxHeight = Math.max(240, window.innerHeight - rect.bottom - 24) + "px";
}

function renderCard(force = false) {
  const node = ensureCard();
  const key = JSON.stringify([state.enforced, state.account, state.plans, state.providers]);
  if (node.classList.contains("is-open") && key === cardKey && !force) return;
  cardKey = key;
  node.replaceChildren(...cardBody());
}

function openCard() {
  if (!state.signedIn) { openSignIn(); return; }
  const node = ensureCard();
  renderCard(true);
  placeCard();
  node.classList.add("is-open");
  document.getElementById("open-account")?.setAttribute("aria-expanded", "true");
  node.querySelector(".account-plan button, #account-key")?.focus({ preventScroll: true });
}

function closeCard() {
  card?.classList.remove("is-open");
  document.getElementById("open-account")?.setAttribute("aria-expanded", "false");
}

function openSignIn() {
  view = ["code", "register", "reset"].includes(view) ? view : "login";
  renderGate(true);
}

// the one entry point: not signed in -> the window, signed in -> the card
export function openAccount() {
  if (card?.classList.contains("is-open")) closeCard();
  else if (state.signedIn) openCard();
  else openSignIn();
}

// ---- the lock: everything but the profile button is blurred and cannot be used -------------------------------------------------
function applyLock(locked) {
  const wasReady = document.body.dataset.libraryReady === "yes";
  document.body.dataset.libraryReady = locked ? "no" : "yes";
  document.body.classList.toggle("is-account-locked", locked);
  if (!locked && !wasReady) document.dispatchEvent(new Event("oa:library-ready"));
  const parts = document.querySelectorAll(".workspace, .player-dock, .case-header .header-actions > *");
  for (const part of parts) if (!part.matches("#open-account, #open-support")) part.toggleAttribute("inert", locked);  // support helps exactly when something blocks
  if (!locked) {
    lockNotice?.remove();
    lockNotice = null;
    return;
  }
  if (!lockNotice) {
    lockNotice = el("div", { class: "account-lock", role: "status" });
    document.body.append(lockNotice);
  }
  const signedIn = state.signedIn;
  lockNotice.replaceChildren(el("strong", { class: "account-lock-title" }, signedIn ? "Купите подписку" : "Войдите, чтобы пользоваться программой"),
    el("p", {}, signedIn ? "Откройте профиль: там оплата и ввод ключа. Остальное откроется сразу после оплаты." : "Создайте аккаунт по почте. Это займёт минуту."),
    el("button", { class: "button button-tape", type: "button", onclick: () => openAccount() }, signedIn ? "Открыть профиль" : "Создать аккаунт или войти"));
}

// nothing may be dropped into the program while it is locked (the drop zone is blurred, but the window still receives drops)
function blockDrops() {
  for (const type of ["dragover", "drop"]) {
    document.addEventListener(type, (event) => {
      if (!isLocked()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
}

let lastIdentity = "";
function renderAccountButton() {
  const identity = state.signedIn && !state.offline && state.account?.active ? state.account.email : "";
  if (identity !== lastIdentity) {
    lastIdentity = identity;
    document.dispatchEvent(new Event("oa:account-changed"));
  }
  const button = document.getElementById("open-account");
  if (!button) return;
  button.dataset.state = !state.signedIn ? "out" : isActive() ? "active" : "inactive";
  const avatar = state.signedIn ? state.account?.avatar || "" : "";
  let photo = button.querySelector(".account-toggle-photo");
  if (avatar && !photo) button.prepend(photo = el("img", { class: "account-toggle-photo", alt: "" }));
  if (photo && photo.getAttribute("src") !== avatar) { if (avatar) photo.src = avatar; else photo.remove(); }
}

function render() {
  renderAccountButton();
  const locked = isLocked();
  applyLock(locked);
  if (wasLocked && !locked) {
    window.dispatchEvent(new Event("oa:access-restored"));
    // the subscription has just started: the program opens
    closeCard();
    if (gate?.open) gate.close();
    if (pay?.open) pay.close();
    autoOpened = false;
    toastFn("Подписка активна. Программа открыта.");
  }
  wasLocked = locked;
  if (locked && !autoOpened && !gate?.open && !card?.classList.contains("is-open")) {
    autoOpened = true;
    openAccount(); // the first thing a newcomer sees: create an account
    return;
  }
  if (card?.classList.contains("is-open")) {
    if (!state.signedIn) closeCard(); else renderCard();
  }
  if (gate?.open) renderGate();
  // the account is not repeated in Settings: the profile button in the header shows all of it
}

export async function refreshAccount() {
  try {
    const response = await fetch("/api/account/state");
    if (response.ok) state = await response.json();
  } catch {
    return;
  }
  render();
}

export async function initAccount({ toast }) {
  toastFn = toast;
  blockDrops();
  await refreshAccount();
  const button = document.getElementById("open-account");
  button?.setAttribute("aria-haspopup", "dialog");
  button?.setAttribute("aria-expanded", "false");
  button?.addEventListener("click", () => { void refreshAccount().then(() => openAccount()); });
  document.getElementById("open-settings")?.addEventListener("click", () => void refreshAccount());
  // any request the server refuses with 402 means the subscription ended while the program was open
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    if (response.status === 402) void refreshAccount();
    return response;
  };
  setInterval(() => void refreshAccount(), 20 * 1000);
}
