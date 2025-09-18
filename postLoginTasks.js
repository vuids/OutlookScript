import { delay } from './helperFunctions.js';

/**
 * Mark the "Other" tab for some post-login functionality
 * @param {Object} page - Puppeteer page object
 */
export async function markOtherTab(page) {
    try {
        console.log("📧 Navigating to junk email settings...");
        
        // Navigate to junk email settings
        await page.goto('https://outlook.live.com/mail/0/options/mail/junkEmail', {
            waitUntil: 'networkidle2',
            timeout: 30000,
        });
        
        // Wait for page to load
        await delay(2000);
        
        // Handle any popups that might appear
        try {
            // Accept All button for privacy popup
            const acceptAllSelector = 'button.ms-Button--primary';
            const acceptAllPopup = await page.$(acceptAllSelector);
            if (acceptAllPopup) {
                console.log("Detected 'Accept All' popup. Clicking the button...");
                await acceptAllPopup.click();
                await delay(1000);
            }

            // Choose layout popup
            const chooseLayoutSelector = 'div.lgJQK';
            const layoutPopup = await page.$(chooseLayoutSelector);
            if (layoutPopup) {
                console.log("Detected 'Choose Your Outlook Layout' popup. Clicking anywhere...");
                await page.click('body');
                await delay(1000);
            }
        } catch (popupError) {
            console.warn(`Popup handling warning: ${popupError.message}`);
        }

        // Add safe sender
        /*try {
            console.log("Adding safe sender...");
            await addSafeSender(page);
        } catch (safeError) {
            console.warn(`Safe sender error: ${safeError.message}`);
        }*/
        
        console.log("✅ Post-login tasks completed");
        
    } catch (error) {
        console.error(`Error in markOtherTab: ${error.message}`);
        // Don't throw - this is a non-critical operation
    }
}

/**
 * Add a safe sender to the Junk Email list (best-effort, non-fatal).
 * @param {import('puppeteer').Page} page
 * @param {string} safeSender e.g. "@example.com" or "noreply@example.com"
 */
export async function addSafeSender(page, safeSender = '@example.com') {
    console.log('Adding safe sender to junk email settings...');
  
    // tiny helper (local) – returns the first visible selector or null
    async function waitForAnyVisible(selectors, timeout = 8000) {
      const joined = selectors.join(',');
      try {
        await page.waitForSelector(joined, { visible: true, timeout });
      } catch {
        return null;
      }
      for (const sel of selectors) {
        const h = await page.$(sel);
        if (h) {
          const box = await h.boundingBox();
          if (box) return sel;
        }
      }
      return null;
    }
  
    try {
      // 1) Make sure we’re on the Junk Email page
      const target = 'https://outlook.live.com/mail/0/options/mail/junkEmail';
      if (!page.url().includes('/options/mail/junkEmail')) {
        await page.goto(target, { waitUntil: 'networkidle2', timeout: 30000 });
      }
  
      // 2) Find and click “Add” button
      const addButtonSelectors = [
        'button[aria-label="Add"]',
        'button[title="Add"]',
        'button[data-automationid="Add"]'
      ];
      const addSel = await waitForAnyVisible(addButtonSelectors, 8000);
      if (!addSel) {
        console.warn('Add Safe Sender button not found. Skipping.');
        return;
      }
      await page.click(addSel);
  
      // 3) Focus the input, type the sender, and confirm
      const inputSelectors = [
        'input[aria-label="Enter a sender or domain"]',
        'input[placeholder*="sender" i]',
        'input[role="textbox"]'
      ];
      const inputSel = await waitForAnyVisible(inputSelectors, 8000);
      if (!inputSel) {
        console.warn('Safe Sender input not found. Skipping.');
        return;
      }
  
      // Click to focus, then type and confirm
      await page.click(inputSel, { clickCount: 1 });
      await page.type(inputSel, safeSender, { delay: 20 });
      await page.keyboard.press('Enter');
  
      console.log('✅ Safe sender added (best-effort).');
    } catch (e) {
      console.warn(`Add Safe Sender failed (non-fatal): ${e.message}`);
    }
  }
  