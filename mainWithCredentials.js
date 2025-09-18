import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { delay, saveCookies, loadCookies } from './helperFunctions.js';
import { markOtherTab } from './postLoginTasks.js'; 
import fs from 'fs';
import path from 'path';
import clipboard from 'clipboardy';

puppeteer.use(StealthPlugin());

// --- UA rotation & human delays ---
const userAgents = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
];
const humanDelay = () => delay(500 + Math.random() * 1500);
const shortDelay = () => delay(100 + Math.random() * 300);

// ---------- 2FA code fetcher ----------
async function getTwoFACode(secret) {
  const twofaBrowser = await puppeteer.launch({
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=VizDisplayCompositor'
    ],
  });

  try {
    const twofaPage = await twofaBrowser.newPage();
    await twofaPage.setUserAgent(userAgents[Math.floor(Math.random() * userAgents.length)]);
    await twofaPage.goto('https://2fa.live', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await twofaPage.waitForSelector('#listToken', { visible: true, timeout: 8000 });
    await shortDelay();
    await twofaPage.click('#listToken', { clickCount: 3 });
    await shortDelay();
    await twofaPage.type('#listToken', secret, { delay: 50 + Math.random() * 100 });
    await shortDelay();
    await twofaPage.click('#submit');
    await twofaPage.waitForSelector('#output', { visible: true, timeout: 12000 });

    let code = null;
    for (let i = 0; i < 15; i++) {
      await delay(1000);
      try {
        const raw = await twofaPage.$eval('#output', el => el.value);
        if (raw && raw.includes('|')) {
          const parsed = raw.split('|')[1]?.trim();
          if (/^\d{6}$/.test(parsed)) { code = parsed; break; }
        }
      } catch {}
    }
    if (!code) throw new Error('Failed to generate valid 2FA code');
    return code;
  } finally {
    await twofaBrowser.close();
  }
}

// ---------- Rules page readiness & frame ----------
async function getRulesFrame(page) {
  if (!page || typeof page.frames !== 'function') {
    throw new Error('getRulesFrame: page is undefined or invalid');
  }
  for (let i = 0; i < 40; i++) {
    const frames = page.frames();
    const match = frames.find(f => /options\/mail\/rules|\/options\/mail/i.test(f.url()));
    if (match) return match;
    await delay(250);
  }
  console.warn('⚠️ Rules iframe not found; using main frame.');
  return page.mainFrame();
}

async function waitForRulesShell(page, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const url = page.url();
    if (/outlook\.live\.com\/mail\/0\/options\/mail\/rules/i.test(url)) break;
    await page.waitForTimeout(150);
  }
  const ok = await page
    .waitForFunction(() => {
      const t = (document.body.innerText || '').toLowerCase();
      const search = document.querySelector(
        'input[role="searchbox"][id^="optionSearch"], input[type="search"][placeholder*="search settings" i]'
      );
      return !!search || t.includes('rules') || t.includes('add new rule') || t.includes('rule name');
    }, { timeout: Math.max(5000, timeout / 2) })
    .then(() => true).catch(() => false);
  if (!ok) await page.waitForTimeout(1500);
}

// Paste-only helper: no typing fallback
async function forcePasteIntoActiveField(page, frame, text) {
  // tiny checker: field value OR a chip rendered with the email
  const hasEmailNow = async () => {
    // check inside the frame DOM
    return await frame.evaluate((email) => {
      const ae = document.activeElement;
      const val = ae && 'value' in ae ? ae.value : '';
      const txtOk = val && (val.toLowerCase().includes(email.toLowerCase()));

      // common chip/pill/recipient selectors in Fluent UI / Outlook
      const chipMatch =
        !!document.querySelector(`[title="${email}"]`) ||
        !!document.querySelector(`[data-content="${email}"]`) ||
        Array.from(document.querySelectorAll('.ms-Persona, .recipient, .fui-Pill, .fui-Tag, .ms-PickerPersona-container, [role="listitem"]'))
          .some(el => (el.textContent || '').toLowerCase().includes(email.toLowerCase()));

      return txtOk || chipMatch;
    }, text);
  };

  // 1) native clipboard paste (⌘/Ctrl + V)
  try { await clipboard.write(text); } catch {}
  const isMac = process.platform === 'darwin';
  const mod = isMac ? 'Meta' : 'Control';

  // Make sure focus is inside the frame by sending an innocuous key first
  await page.keyboard.press('Tab'); // harmless nudge; Outlook often keeps focus in the right place
  await delay(80);

  // Try Ctrl/Meta+V
  await page.keyboard.down(mod);
  await page.keyboard.press('v');
  await page.keyboard.up(mod);
  await delay(200);

  if (await hasEmailNow()) return;

  // 2) Try Shift+Insert (Windows paste alternative)
  await page.keyboard.down('Shift');
  await page.keyboard.press('Insert');
  await page.keyboard.up('Shift');
  await delay(200);

  if (await hasEmailNow()) return;

  // 3) Synthetic paste event inside the frame
  const pasted = await frame.evaluate(async (email) => {
    const ae = document.activeElement;
    if (!ae) return false;

    // ensure focus
    if (typeof ae.focus === 'function') ae.focus();

    // Build a DataTransfer with our email
    let dt;
    try {
      dt = new DataTransfer();
      dt.setData('text/plain', email);
    } catch {
      // Fallback: not all environments expose DataTransfer constructor
      dt = { getData: () => email };
    }

    // Try ClipboardEvent with clipboardData
    try {
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: dt });
      const ok = ae.dispatchEvent(ev);
      // Some inputs require explicit input/change after paste
      if (!('value' in ae) && ae.isContentEditable) {
        document.execCommand('insertText', false, email);
      }
      return ok;
    } catch {
      // Fallback: execCommand insertText (not “paste”, but often treated similarly)
      try {
        ae.focus();
        const ok = document.execCommand('insertText', false, email);
        // also try setting value to trigger input events
        if ('value' in ae) {
          ae.value = email;
          ae.dispatchEvent(new Event('input', { bubbles: true }));
          ae.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return ok;
      } catch {
        return false;
      }
    }
  }, text);

  await delay(250);
  if (await hasEmailNow()) return;

  // As a last nudge, hit Enter to force chip creation if UI waits for confirm
  await page.keyboard.press('Enter');
  await delay(200);
  if (await hasEmailNow()) return;

  throw new Error('forcePasteIntoActiveField: paste did not register in the recipient field');
}

// ---------- Click “Save” in Rules frame ----------
async function clickSaveInFrame(frame) {
  const findSave = async () => {
    let el = await frame.$('button[aria-label="Save"]') || await frame.$('button[title="Save"]');
    if (el) return el;
    const [byText] = await frame.$x("//button[normalize-space()='Save' or contains(normalize-space(),'Save')]");
    if (byText) return byText;
    const h = await frame.evaluateHandle(() => {
      const btns = [...document.querySelectorAll('button')];
      const norm = s => (s || '').trim().toLowerCase();
      return btns.find(b => norm(b.innerText) === 'save' || norm(b.innerText).includes('save')) || null;
    });
    return h && h.asElement ? h.asElement() : null;
  };

  const isClickable = async (el) => {
    return await frame.evaluate((btn) => {
      if (!btn) return false;
      const cs = getComputedStyle(btn);
      const r = btn.getBoundingClientRect();
      const ariaDisabled = btn.getAttribute('aria-disabled') === 'true';
      const disabled = !!btn.disabled || ariaDisabled;
      const visible = r.width > 0 && r.height > 0 && cs.visibility !== 'hidden';
      return visible && !disabled;
    }, el);
  };

  for (let attempt = 1; attempt <= 12; attempt++) {
    let saveBtn = await findSave();
    if (!saveBtn) { await frame.evaluate(() => window.scrollBy(0, 250)); await delay(300); continue; }

    try { await frame.evaluate(el => el.scrollIntoView({ block: 'center' }), saveBtn); } catch {}
    for (let i = 0; i < 15; i++) { if (await isClickable(saveBtn)) break; await delay(200); }

    try { await saveBtn.click({ delay: 25 }); }
    catch {
      try { await frame.evaluate(el => el.click(), saveBtn); }
      catch {
        const box = await saveBtn.boundingBox();
        if (box) await frame.page().mouse.click(box.x + box.width / 2, Math.max(box.y + box.height / 2, 5));
      }
    }

    await delay(2000);

    const saved = await Promise.race([
      frame.waitForFunction(
        () => (document.body.innerText || '').toLowerCase().includes('rule saved'),
        { timeout: 4000 }
      ).then(() => true).catch(() => false),
      frame.waitForSelector('input[aria-label="Rule name"]', { visible: false, timeout: 4000 })
           .then(() => true).catch(() => false),
      frame.page().waitForFunction(
        () => location.href.includes('/options/mail/rules'),
        { timeout: 4000 }
      ).then(() => true).catch(() => false),
    ]);

    if (saved) return true;
    await delay(300);
  }
  throw new Error('Save button could not be clicked/confirmed after retries');
}

// ---------- 2FA entry (fixed submit) ----------
async function handle2FA(page, twofa) {
  console.log("🔐 Starting stealth 2FA handling...");
  const code = await getTwoFACode(twofa);
  console.log(`🔑 2FA code ready: ${code}`);
  await humanDelay();

  const possibleSelectors = [
    '#floatingLabelInput5',
    '#otc-confirmation-input',
    '#idTxtBx_SAOTCC_OTC',
    'input[data-testid="otc-confirmation-input"]',
    'input[name="otc"]',
    'input[type="tel"]',
    'input[type="text"]:not([type="hidden"]):not([type="search"])',
    'input[inputmode="numeric"]',
    'input[maxlength="6"]',
    'input[maxlength="8"]'
  ];

  let inputSelector = null;

  for (let attempt = 1; attempt <= 5 && !inputSelector; attempt++) {
    console.log(`🔍 Field search attempt ${attempt}/5...`);
    for (const selector of possibleSelectors) {
      const info = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          visible: el.offsetParent !== null,
          w: r.width, h: r.height, type: el.type
        };
      }, selector).catch(() => null);
      if (info && info.visible && info.w > 0 && info.h > 0) { inputSelector = selector; break; }
    }
    if (!inputSelector) { await delay(2000 * attempt); }
  }

  if (!inputSelector) {
    inputSelector = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input')].filter(i =>
        i.offsetParent !== null && !['hidden','submit','button','search'].includes(i.type)
      );
      const likely = inputs.find(i =>
        i.type === 'tel' || i.inputMode === 'numeric' || (i.maxLength && i.maxLength <= 8) ||
        /otc|code/i.test(i.name || '') || /otc|code/i.test(i.id || '') || /code/i.test(i.placeholder || '')
      );
      if (!likely) return null;
      return likely.id ? `#${likely.id}` : (likely.name ? `input[name="${likely.name}"]` : `input[type="${likely.type}"]`);
    });
    if (!inputSelector) throw new Error("All 2FA input fields disappeared");
    console.log(`⚠️ Using fallback field: ${inputSelector}`);
  }

  // enter code
  await page.focus(inputSelector);
  await shortDelay();
  await page.evaluate(sel => { const el = document.querySelector(sel); if (el) { el.value=''; el.focus(); } }, inputSelector);
  await shortDelay();
  await page.type(inputSelector, code, { delay: 150 + Math.random() * 100 });
  await shortDelay();

  // submit (no :contains; use XPath-by-text + id fallbacks)
  const tryClickByText = async (texts) => {
    for (const t of texts) {
      const [btn] = await page.$x(`//button[normalize-space()='${t}'] | //input[@type='submit' and @value='${t}']`);
      if (btn) {
        const vis = await page.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
        }, btn);
        if (vis) { await btn.click(); return true; }
      }
    }
    return false;
  };

  let submitted =
    await tryClickByText(['Verify','Next','Submit','Continue']) ||
    !!(await (async () => {
      const btn = await page.$('#idSubmit_SAOTCC_Continue, #oneTimeCodePrimaryButton, button[type="submit"], input[type="submit"]');
      if (btn) { await btn.click(); return true; }
      return false;
    })());

  if (!submitted) { await page.keyboard.press('Enter'); }

  await delay(5000);
  const check = await page.evaluate(() => {
    const txt = (document.body.innerText || '').toLowerCase();
    return {
      url: location.href,
      still2fa: txt.includes('enter the code') || txt.includes('verification code') || txt.includes('authenticator app'),
      hasError: txt.includes('incorrect') || txt.includes('invalid') || txt.includes('expired'),
      hasField: !!document.querySelector('#floatingLabelInput5, #otc-confirmation-input, #idTxtBx_SAOTCC_OTC')
    };
  });

  console.log(`🔍 2FA result: URL=${check.url.substring(0,50)}..., Has2FA=${check.still2fa}, HasError=${check.hasError}`);
  if (!check.still2fa && !check.hasField) return;
  if (check.hasError) throw new Error("2FA code was rejected by Microsoft");
  throw new Error("2FA failed - still on 2FA page");
}

// ---------- Rule creation (selectors-first; keystroke fallback) ----------
async function createForwardAllRule(page, forwardTo, { maxAttempts = 2 } = {}) {
  if (!forwardTo) throw new Error('createForwardAllRule: forwardTo is required');

  const RULES_URL = 'https://outlook.live.com/mail/0/options/mail/rules?deeplink=mail%2F0%2F%3Fnlp%3D0';
  const press = async (key, ms = 60) => { await page.keyboard.press(key); await delay(ms); };
  const typeSlow = async (text, ms = 20) => { await page.keyboard.type(text, { delay: ms }); await delay(80); };

  async function _goto() {
    await page.goto(RULES_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForRulesShell(page);
  }

  async function _findButton(frame, texts = []) {
    for (const t of texts) {
      const h = await frame.$(`button[aria-label="${t}"]`) || await frame.$(`button[title="${t}"]`);
      if (h) return h;
    }
    for (const t of texts) {
      const [h] = await frame.$x(`//button[normalize-space()='${t}' or contains(normalize-space(),'${t}')]`);
      if (h) return h;
    }
    const handle = await frame.evaluateHandle((arr) => {
      const btns = Array.from(document.querySelectorAll('button'));
      const norm = s => (s || '').trim().toLowerCase();
      return btns.find(b => arr.some(t => norm(b.innerText) === t.toLowerCase() || norm(b.innerText).includes(t.toLowerCase()))) || null;
    }, texts);
    return handle && handle.asElement ? handle.asElement() : null;
  }

  async function _pasteOrType(text) {
    const isMac = process.platform === 'darwin';
    const mod = isMac ? 'Meta' : 'Control';
    try { await clipboard.write(text); } catch {}
    const hasText = async expected => {
      return await page.evaluate(exp => {
        const el = document.activeElement;
        const val = el ? (('value' in el) ? el.value : el.textContent) : '';
        return !!val && val.toLowerCase().includes(exp.toLowerCase());
      }, expected);
    };
    await page.keyboard.down(mod); await page.keyboard.press('v'); await page.keyboard.up(mod);
    await delay(150);
    if (await hasText(text)) return;
    await typeSlow(text, 18);
    if (await hasText(text)) return;
    await page.evaluate(exp => {
      const el = document.activeElement;
      if (!el) return;
      if ('value' in el) { el.value = exp; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
      else { el.textContent = exp; el.dispatchEvent(new InputEvent('input', { bubbles: true, data: exp })); }
    }, text);
  }

  async function selectorPath() {
    console.log('➡️  Rules (selector path)…');
    await _goto();
    const frame = await getRulesFrame(page); // <-- pass page

    // Add new rule
    console.log('➕ Clicking "Add new rule"…');
    let add = null;
    for (let i = 0; i < 8 && !add; i++) {
      add = await _findButton(frame, ['Add new rule']);
      if (!add) { await frame.evaluate(() => window.scrollBy(0, 200)); await delay(350); }
    }
    if (!add) throw new Error('Add new rule button not found');
    try { await frame.evaluate(el => el.scrollIntoView({ block: 'center' }), add); } catch {}
    try { await add.click({ delay: 30 }); } catch { await frame.evaluate(el => el.click(), add); }
    await delay(900);

    // Name
    const nameInput = await frame.$('input[aria-label="Rule name"]') ||
                      await frame.$('input[placeholder*="Name" i]') ||
                      await frame.$('input[role="textbox"]');
    if (nameInput) { try { await nameInput.click({ clickCount: 3 }); } catch {} }
    else { await page.mouse.click(400, 200); }
    await typeSlow('Forward All');

    // Condition & Action
    await press('Tab'); await typeSlow('APP'); await press('Enter'); await delay(200);
    await press('Tab'); await press('Tab'); await typeSlow('For'); await press('Enter'); await delay(200);

    // Recipient (PASTE ONLY)
await press('Tab');
const frameForPaste = frame; // just explicit naming
await forcePasteIntoActiveField(page, frameForPaste, forwardTo);
// Enter to confirm chip if needed
await press('Enter');
    // Save
    console.log('💾 Saving…');
    await clickSaveInFrame(frame);

    // extra confirm (non-fatal)
    await frame.waitForFunction(
      () => (document.body.innerText || '').toLowerCase().includes('rule saved'),
      { timeout: 8000 }
    ).catch(() => {});
  }

  async function keystrokePath() {
    console.log('➡️  Rules (keystroke fallback)…');
    await _goto();
    const frame = await getRulesFrame(page); // <-- pass page

    await frame.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.click(10, 10);
    await delay(120);

    await press('Tab'); await press('Tab'); await press('Tab'); await press('Enter'); await delay(900);
    await typeSlow('Forward All');
    await press('Tab'); await typeSlow('APP'); await press('Enter'); await delay(200);
    await press('Tab'); await press('Tab'); await typeSlow('For'); await press('Enter'); await delay(200);
    await press('Tab'); await _pasteOrType(forwardTo); await press('Enter');

    await clickSaveInFrame(frame);
  }

  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try { console.log(`🌀 Attempt ${attempt}/${maxAttempts} — selectors first`); await selectorPath(); return; }
    catch (e) {
      console.warn(`Selector path failed: ${e.message}`);
      lastErr = e;
      try { console.log(`🌀 Attempt ${attempt}/${maxAttempts} — keystroke fallback`); await keystrokePath(); return; }
      catch (e2) { console.warn(`Keystroke fallback failed: ${e2.message}`); lastErr = e2; }
    }
  }

  try {
    const dir = './results/screenshots';
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const ts = Date.now();
    await page.screenshot({ path: `${dir}/rules_failure_${ts}.png`, fullPage: true });
    console.warn(`📸 Saved failure screenshot: results/screenshots/rules_failure_${ts}.png`);
  } catch {}
  throw new Error(`Failed to create forwarding rule: ${lastErr?.message || 'unknown error'}`);
}


export async function mainWithCredentials(email, password, proxyInfo, twofa,forwardTo) {
    const [ip, port, username, pwd] = proxyInfo.split(':');
    const proxyUrl = `http://${ip}:${port}`;
    
    const browser = await puppeteer.launch({
      headless: false,
      args: [
        `--proxy-server=${proxyUrl}`,
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--disable-features=VizDisplayCompositor',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--disable-extensions',
        '--disable-plugins',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding'
      ],
    });
    
    let page = await browser.newPage();
    
    try {
      // Anti-detection setup
      await page.setViewport({ 
        width: 1366 + Math.floor(Math.random() * 100), 
        height: 768 + Math.floor(Math.random() * 100) 
      });
      
      const userAgent = userAgents[Math.floor(Math.random() * userAgents.length)];
      await page.setUserAgent(userAgent);
      
      // Remove automation indicators
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'webdriver', {
          get: () => undefined,
        });
        
        // Mock languages and plugins to look more human
        Object.defineProperty(navigator, 'languages', {
          get: () => ['en-US', 'en'],
        });
        
        // Mock screen properties
        Object.defineProperty(screen, 'availHeight', {
          get: () => 1040,
        });
        Object.defineProperty(screen, 'availWidth', {
          get: () => 1920,
        });
      });
      
      await page.authenticate({ username, password: pwd });
      
      // Human-like navigation delay
      await humanDelay();
      
      console.log("🌐 Navigating to login page...");
      try {
        await page.goto('https://login.live.com', { 
          waitUntil: 'domcontentloaded', 
          timeout: 20000 
        });
      } catch (navError) {
        if (navError.message.includes('ERR_ABORTED') || navError.message.includes('net::')) {
          throw new Error("Network/Proxy error");
        }
        throw navError;
      }
      
      await shortDelay();
      
      // Verify we're on the right page
      const currentUrl = page.url();
      if (!currentUrl.includes('login.live.com')) {
        throw new Error(`Unexpected redirect: ${currentUrl}`);
      }
      
      // Check if already on 2FA
      const is2FAPrompt = await page.evaluate(() => {
        const bodyText = document.body.innerText.toLowerCase();
        return bodyText.includes("enter the code") ||
               bodyText.includes("authenticator app") ||
               !!document.querySelector('#floatingLabelInput5') ||
               !!document.querySelector('#otc-confirmation-input');
      });
      
      if (is2FAPrompt) {
        console.log("🔐 Already on 2FA page");
        await handle2FA(page, twofa);
      } else {
        console.log("📧 Starting login flow...");
        
        // Find and enter email
        const emailSelectors = ['#i0116', '#usernameEntry', 'input[name="loginfmt"]', 'input[type="email"]'];
        let emailField = null;
        
        for (const selector of emailSelectors) {
          try {
            await page.waitForSelector(selector, { visible: true, timeout: 8000 });
            emailField = selector;
            break;
          } catch (err) {
            continue;
          }
        }
        
        if (!emailField) {
          throw new Error("Email field not found");
        }
        
        await page.focus(emailField);
        await shortDelay();
        await page.type(emailField, email, { delay: 80 + Math.random() * 40 });
        await humanDelay();
        
        // Click Next
        const nextBtn = await page.$('button[type="submit"]') || await page.$('#idSIButton9');
        if (nextBtn) {
          await nextBtn.click();
        } else {
          await page.keyboard.press('Enter');
        }
        
        await humanDelay();
        
        // Find and enter password
        const passwordSelectors = ['#i0118', '#passwordEntry', 'input[name="passwd"]', 'input[type="password"]'];
        let passwordField = null;
        
        for (const selector of passwordSelectors) {
          try {
            await page.waitForSelector(selector, { visible: true, timeout: 10000 });
            passwordField = selector;
            break;
          } catch (err) {
            continue;
          }
        }
        
        if (!passwordField) {
          throw new Error("Password field not found");
        }
        
        await page.focus(passwordField);
        await shortDelay();
        await page.type(passwordField, password, { delay: 80 + Math.random() * 40 });
        await humanDelay();
        
        // Click Sign In
        const signInBtn = await page.$('button[type="submit"]') || await page.$('#idSIButton9');
        if (signInBtn) {
          await signInBtn.click();
        } else {
          await page.keyboard.press('Enter');
        }
        
        // Wait for navigation
        await delay(4000);
        
        // Check for errors
        const loginResult = await page.evaluate(() => {
          const bodyText = document.body.innerText.toLowerCase();
          return {
            hasError: bodyText.includes("incorrect") || 
                     bodyText.includes("blocked") ||
                     bodyText.includes("sign-in is blocked"),
            needs2FA: bodyText.includes("enter the code") ||
                     bodyText.includes("authenticator app") ||
                     !!document.querySelector('#floatingLabelInput5') ||
                     !!document.querySelector('#otc-confirmation-input'),
            currentUrl: window.location.href
          };
        });
        
        if (loginResult.hasError) {
          throw new Error("Login credentials rejected");
        }
        
        if (loginResult.needs2FA) {
          console.log("🔐 2FA required");
          await handle2FA(page, twofa);
        }
      }
      
      // Handle Stay Signed In
      await humanDelay();
      try {
        const stayBtn = await page.$('button[data-testid="primaryButton"]');
        if (stayBtn) {
          await stayBtn.click();
          await humanDelay();
        }
      } catch (err) {
        // Ignore
      }
      
      // Complete login
      console.log("🎉 Login successful, completing tasks...");
      await markOtherTab(page);
      await saveCookies(page, email);
      try {
        if (forwardTo) {
          await createForwardAllRule(page, forwardTo);
        } else {
          console.log('No forwardTo provided; skipping rule creation.');
        }
      } catch (e) {
        console.warn(`⚠️ Failed to create forwarding rule: ${e.message}`);
      }
      await browser.close();
      return { email, success: true };
      
    } catch (err) {
      const errorMsg = err.message;
      
      try {
        await browser.close();
      } catch (closeErr) {
        // Ignore
      }
      
      // Return categorized errors
      if (errorMsg.includes('Network/Proxy') || errorMsg.includes('ERR_ABORTED')) {
        return { email, success: false, error: "Network/Proxy error" };
      } else if (errorMsg.includes('All 2FA input fields disappeared')) {
        return { email, success: false, error: "Microsoft blocked 2FA automation" };
      } else if (errorMsg.includes('2FA')) {
        return { email, success: false, error: "2FA handling failed" };
      } else {
        return { email, success: false, error: errorMsg };
      }
    }
}