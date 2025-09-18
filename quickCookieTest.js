import { mainWithCredentials } from './mainWithCredentials.js';
import { readCsv } from './helperFunctions.js';
import fs from 'fs';
import path from 'path';

// Quick cookie validation function
function validateCookies(email) {
    const cookiePath = path.join('./cookies', `${email.replace(/[@.]/g, '_')}.json`);
    
    if (!fs.existsSync(cookiePath)) {
        return { status: '❌ No cookies', path: cookiePath };
    }

    try {
        const cookies = JSON.parse(fs.readFileSync(cookiePath, 'utf8'));
        const fileStats = fs.statSync(cookiePath);
        const ageHours = Math.round((Date.now() - fileStats.mtime.getTime()) / (1000 * 60 * 60));
        
        // Check for Microsoft auth cookies
        const authCookies = cookies.filter(c => 
            c.name.includes('MSPAuth') || 
            c.name.includes('WLSSC') ||
            c.domain.includes('live.com')
        );

        const status = authCookies.length > 0 ? '✅ Valid cookies' : '⚠️ No auth cookies';
        
        return {
            status,
            total: cookies.length,
            auth: authCookies.length,
            age: `${ageHours}h`,
            size: `${Math.round(fileStats.size / 1024)}KB`
        };
    } catch (error) {
        return { status: '❌ Invalid JSON', error: error.message };
    }
}

// Test single account with detailed output
async function testSingleAccount(email, password, proxyStr, twofa) {
    console.log(`\n🧪 Testing: ${email}`);
    console.log('='.repeat(50));
    
    // Check cookies before test
    const beforeCookies = validateCookies(email);
    console.log(`📁 Before: ${beforeCookies.status}`);
    if (beforeCookies.total) {
        console.log(`   ${beforeCookies.total} cookies, ${beforeCookies.auth} auth, ${beforeCookies.age} old`);
    }
    
    console.log(`🚀 Starting login test...`);
    const startTime = Date.now();
    
    try {
        const result = await mainWithCredentials(email, password, proxyStr, twofa);
        const duration = Math.round((Date.now() - startTime) / 1000);
        
        // Check cookies after test
        const afterCookies = validateCookies(email);
        
        console.log(`⏱️ Duration: ${duration}s`);
        console.log(`📁 After: ${afterCookies.status}`);
        if (afterCookies.total) {
            console.log(`   ${afterCookies.total} cookies, ${afterCookies.auth} auth, ${afterCookies.age} old`);
        }
        
        if (result.success) {
            console.log(`✅ SUCCESS: Login completed successfully`);
            return { success: true, duration, beforeCookies, afterCookies };
        } else {
            console.log(`❌ FAILED: ${result.error}`);
            return { success: false, error: result.error, duration, beforeCookies, afterCookies };
        }
        
    } catch (error) {
        const duration = Math.round((Date.now() - startTime) / 1000);
        console.log(`💥 EXCEPTION: ${error.message}`);
        
        const afterCookies = validateCookies(email);
        return { success: false, error: error.message, duration, beforeCookies, afterCookies };
    }
}

// Main test runner
async function runQuickTest() {
    console.log(`🧪 QUICK COOKIE TEST`);
    console.log(`==================\n`);
    
    try {
        // Read accounts
        const accounts = await readCsv('./input.csv');
        console.log(`📊 Found ${accounts.length} accounts in input.csv`);
        
        // Test first few accounts
        const testCount = Math.min(3, accounts.length);
        console.log(`🎯 Testing first ${testCount} accounts...\n`);
        
        const results = [];
        
        for (let i = 0; i < testCount; i++) {
            const account = accounts[i];
            const result = await testSingleAccount(
                account.email, 
                account.password, 
                account.proxy_str, 
                account.twofa
            );
            
            results.push({ ...result, email: account.email });
            
            // Brief pause between tests
            if (i < testCount - 1) {
                console.log(`⏳ Waiting 3 seconds before next test...\n`);
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
        }
        
        // Summary
        console.log(`\n📊 SUMMARY`);
        console.log('='.repeat(30));
        
        const successful = results.filter(r => r.success).length;
        const failed = results.length - successful;
        const successRate = Math.round((successful / results.length) * 100);
        
        console.log(`Total Tests: ${results.length}`);
        console.log(`Successful: ${successful}`);
        console.log(`Failed: ${failed}`);
        console.log(`Success Rate: ${successRate}%`);
        
        // Individual results
        console.log(`\nDetailed Results:`);
        results.forEach((result, i) => {
            const status = result.success ? '✅' : '❌';
            console.log(`${i + 1}. ${status} ${result.email} (${result.duration}s)`);
            if (!result.success) {
                console.log(`   Error: ${result.error}`);
            }
            if (result.beforeCookies.total) {
                console.log(`   Cookies: ${result.beforeCookies.total} → ${result.afterCookies.total || 0}`);
            }
        });
        
        return results;
        
    } catch (error) {
        console.error(`💥 Test failed: ${error.message}`);
        throw error;
    }
}

// Run if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
    runQuickTest()
        .then(() => {
            console.log(`\n🎉 Quick test completed!`);
        })
        .catch(error => {
            console.error(`\n💥 Quick test failed:`, error.message);
            process.exit(1);
        });
}