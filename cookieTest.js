import { mainWithCredentials } from './mainWithCredentials.js';
import { readCsv, delay } from './helperFunctions.js';
import fs from 'fs';
import path from 'path';

// Enhanced cookie testing functionality
class CookieTester {
    constructor() {
        this.testResults = [];
        this.cookiesDir = path.resolve('./cookies');
        this.testStartTime = Date.now();
    }

    // Test cookie file validation
    validateCookieFile(email) {
        const cookiePath = path.join(this.cookiesDir, `${email.replace(/[@.]/g, '_')}.json`);
        
        try {
            if (!fs.existsSync(cookiePath)) {
                return { valid: false, reason: 'File does not exist' };
            }

            const cookieData = fs.readFileSync(cookiePath, 'utf8');
            const cookies = JSON.parse(cookieData);

            if (!Array.isArray(cookies)) {
                return { valid: false, reason: 'Not an array' };
            }

            if (cookies.length === 0) {
                return { valid: false, reason: 'Empty array' };
            }

            // Check for essential Microsoft cookies
            const essentialCookies = ['MSFPC', 'MSCC', 'ai_session'];
            const cookieNames = cookies.map(c => c.name);
            const hasEssential = essentialCookies.some(name => cookieNames.includes(name));

            // Check for authentication cookies
            const authCookies = cookies.filter(c => 
                c.name.includes('MSPAuth') ||
                c.name.includes('MSPSoft') ||
                c.name.includes('WLSSC') ||
                c.domain.includes('live.com') ||
                c.domain.includes('outlook.com')
            );

            const fileStats = fs.statSync(cookiePath);
            const ageInHours = (Date.now() - fileStats.mtime.getTime()) / (1000 * 60 * 60);

            return {
                valid: true,
                totalCookies: cookies.length,
                authCookies: authCookies.length,
                hasEssential,
                ageInHours: Math.round(ageInHours * 10) / 10,
                fileSize: Math.round(fileStats.size / 1024) + 'KB',
                domains: [...new Set(cookies.map(c => c.domain))],
                lastModified: fileStats.mtime.toLocaleString()
            };

        } catch (error) {
            return { valid: false, reason: `Parse error: ${error.message}` };
        }
    }

    // Test individual account with detailed logging
    async testAccount(email, password, proxyStr, twofa, testType = 'cookie_only') {
        console.log(`\n🧪 === TESTING: ${email} (${testType}) ===`);
        
        const cookieValidation = this.validateCookieFile(email);
        console.log(`🍪 Cookie validation:`, cookieValidation);

        const startTime = Date.now();
        
        try {
            // Test different scenarios
            let result;
            switch (testType) {
                case 'cookie_only':
                    result = await this.testCookieOnly(email, password, proxyStr, twofa);
                    break;
                case 'full_login':
                    result = await this.testFullLogin(email, password, proxyStr, twofa);
                    break;
                case 'cookie_comparison':
                    result = await this.testCookieComparison(email, password, proxyStr, twofa);
                    break;
            }

            const duration = Date.now() - startTime;
            
            const testResult = {
                email,
                testType,
                success: result.success,
                duration: Math.round(duration / 1000) + 's',
                error: result.error || null,
                cookieValidation,
                timestamp: new Date().toLocaleString()
            };

            this.testResults.push(testResult);
            
            console.log(`✅ Test completed in ${testResult.duration}`);
            if (result.success) {
                console.log(`🎉 SUCCESS: ${testType} worked for ${email}`);
            } else {
                console.log(`❌ FAILED: ${result.error}`);
            }

            return testResult;

        } catch (error) {
            const duration = Date.now() - startTime;
            const testResult = {
                email,
                testType,
                success: false,
                duration: Math.round(duration / 1000) + 's',
                error: error.message,
                cookieValidation,
                timestamp: new Date().toLocaleString()
            };

            this.testResults.push(testResult);
            console.log(`💥 EXCEPTION: ${error.message}`);
            return testResult;
        }
    }

    // Test cookie-only login (skip credentials)
    async testCookieOnly(email, password, proxyStr, twofa) {
        console.log(`🍪 Testing cookie-only restoration for ${email}...`);
        
        // This will attempt cookie restoration first
        return await mainWithCredentials(email, password, proxyStr, twofa);
    }

    // Test full login (delete cookies first)
    async testFullLogin(email, password, proxyStr, twofa) {
        console.log(`🔐 Testing full login for ${email} (cookies deleted)...`);
        
        // Delete existing cookies to force full login
        const cookiePath = path.join(this.cookiesDir, `${email.replace(/[@.]/g, '_')}.json`);
        if (fs.existsSync(cookiePath)) {
            fs.unlinkSync(cookiePath);
            console.log(`🗑️ Deleted existing cookies for ${email}`);
        }

        return await mainWithCredentials(email, password, proxyStr, twofa);
    }

    // Test both cookie and full login for comparison
    async testCookieComparison(email, password, proxyStr, twofa) {
        console.log(`⚖️ Testing cookie vs full login comparison for ${email}...`);
        
        // First try cookie restoration
        const cookieResult = await this.testCookieOnly(email, password, proxyStr, twofa);
        
        if (cookieResult.success) {
            console.log(`✅ Cookie restoration successful, no need for full login test`);
            return cookieResult;
        }

        console.log(`⚠️ Cookie restoration failed, trying full login...`);
        await delay(2000); // Brief pause

        // Then try full login
        const fullResult = await this.testFullLogin(email, password, proxyStr, twofa);
        
        return {
            success: fullResult.success,
            error: fullResult.error,
            cookieResult: cookieResult.success,
            fullResult: fullResult.success,
            comparison: `Cookie: ${cookieResult.success ? 'PASS' : 'FAIL'}, Full: ${fullResult.success ? 'PASS' : 'FAIL'}`
        };
    }

    // Generate comprehensive test report
    generateReport() {
        const totalTests = this.testResults.length;
        const successfulTests = this.testResults.filter(r => r.success).length;
        const failedTests = totalTests - successfulTests;
        const successRate = totalTests > 0 ? Math.round((successfulTests / totalTests) * 100) : 0;

        const totalDuration = Date.now() - this.testStartTime;
        const avgDuration = totalTests > 0 ? Math.round((totalDuration / totalTests) / 1000) : 0;

        // Group results by test type
        const byTestType = this.testResults.reduce((acc, result) => {
            if (!acc[result.testType]) {
                acc[result.testType] = { total: 0, success: 0, failed: 0 };
            }
            acc[result.testType].total++;
            if (result.success) {
                acc[result.testType].success++;
            } else {
                acc[result.testType].failed++;
            }
            return acc;
        }, {});

        // Analyze cookie validation results
        const cookieStats = this.testResults.map(r => r.cookieValidation).filter(cv => cv.valid);
        const avgCookies = cookieStats.length > 0 ? 
            Math.round(cookieStats.reduce((sum, cv) => sum + cv.totalCookies, 0) / cookieStats.length) : 0;

        const report = {
            summary: {
                totalTests,
                successfulTests,
                failedTests,
                successRate: `${successRate}%`,
                totalDuration: `${Math.round(totalDuration / 1000)}s`,
                avgDurationPerTest: `${avgDuration}s`
            },
            byTestType,
            cookieAnalysis: {
                validCookieFiles: cookieStats.length,
                avgCookiesPerFile: avgCookies,
                avgFileAge: cookieStats.length > 0 ? 
                    Math.round(cookieStats.reduce((sum, cv) => sum + cv.ageInHours, 0) / cookieStats.length * 10) / 10 + 'h' : 'N/A'
            },
            failures: this.testResults.filter(r => !r.success).map(r => ({
                email: r.email,
                testType: r.testType,
                error: r.error,
                cookieValid: r.cookieValidation.valid
            })),
            detailedResults: this.testResults
        };

        return report;
    }

    // Save test report to file
    saveReport(report) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const reportPath = path.join('./results', `cookie-test-report-${timestamp}.json`);
        
        // Ensure results directory exists
        if (!fs.existsSync('./results')) {
            fs.mkdirSync('./results', { recursive: true });
        }

        fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
        console.log(`📄 Test report saved to: ${reportPath}`);
        return reportPath;
    }
}

// Main test function
async function runCookieTests() {
    console.log(`🧪 ========================================`);
    console.log(`🧪 COOKIE LOADING & PROCESSING TEST SUITE`);
    console.log(`🧪 ========================================\n`);

    const tester = new CookieTester();

    try {
        // Read test accounts from CSV
        console.log(`📁 Reading test accounts from input.csv...`);
        const accounts = await readCsv('./input.csv');
        
        if (accounts.length === 0) {
            throw new Error('No accounts found in input.csv');
        }

        console.log(`📊 Found ${accounts.length} accounts for testing`);

        // Get test configuration from user or use defaults
        const testConfig = {
            maxAccounts: 5, // Test first 5 accounts
            testTypes: ['cookie_only', 'full_login'], // Test types to run
            delayBetweenTests: 3000 // 3 seconds between tests
        };

        console.log(`⚙️ Test Configuration:`, testConfig);
        console.log(`\n🚀 Starting tests...\n`);

        const testAccounts = accounts.slice(0, testConfig.maxAccounts);

        // Run tests for each account and test type
        for (let i = 0; i < testAccounts.length; i++) {
            const account = testAccounts[i];
            const { email, password, proxy_str, twofa } = account;

            console.log(`\n📊 Testing account ${i + 1}/${testAccounts.length}: ${email}`);

            for (const testType of testConfig.testTypes) {
                await tester.testAccount(email, password, proxy_str, twofa, testType);
                
                // Delay between test types for the same account
                if (testConfig.testTypes.indexOf(testType) < testConfig.testTypes.length - 1) {
                    console.log(`⏳ Waiting ${testConfig.delayBetweenTests/1000}s before next test type...`);
                    await delay(testConfig.delayBetweenTests);
                }
            }

            // Delay between accounts
            if (i < testAccounts.length - 1) {
                console.log(`⏳ Waiting ${testConfig.delayBetweenTests/1000}s before next account...`);
                await delay(testConfig.delayBetweenTests);
            }
        }

        // Generate and display report
        console.log(`\n📊 ========================================`);
        console.log(`📊 GENERATING TEST REPORT`);
        console.log(`📊 ========================================\n`);

        const report = tester.generateReport();
        
        // Display summary
        console.log(`📈 TEST SUMMARY:`);
        console.log(`   Total Tests: ${report.summary.totalTests}`);
        console.log(`   Successful: ${report.summary.successfulTests}`);
        console.log(`   Failed: ${report.summary.failedTests}`);
        console.log(`   Success Rate: ${report.summary.successRate}`);
        console.log(`   Total Duration: ${report.summary.totalDuration}`);
        console.log(`   Avg Per Test: ${report.summary.avgDurationPerTest}`);

        console.log(`\n🍪 COOKIE ANALYSIS:`);
        console.log(`   Valid Cookie Files: ${report.cookieAnalysis.validCookieFiles}`);
        console.log(`   Avg Cookies Per File: ${report.cookieAnalysis.avgCookiesPerFile}`);
        console.log(`   Avg File Age: ${report.cookieAnalysis.avgFileAge}`);

        console.log(`\n📋 BY TEST TYPE:`);
        Object.entries(report.byTestType).forEach(([type, stats]) => {
            const rate = Math.round((stats.success / stats.total) * 100);
            console.log(`   ${type}: ${stats.success}/${stats.total} (${rate}%)`);
        });

        if (report.failures.length > 0) {
            console.log(`\n❌ FAILURES:`);
            report.failures.forEach((failure, i) => {
                console.log(`   ${i + 1}. ${failure.email} (${failure.testType}): ${failure.error}`);
            });
        }

        // Save detailed report
        const reportPath = tester.saveReport(report);
        
        console.log(`\n✅ Testing completed! Check ${reportPath} for detailed results.`);
        
        return report;

    } catch (error) {
        console.error(`💥 Test suite failed: ${error.message}`);
        console.error(error.stack);
        
        // Still try to generate a report with what we have
        const partialReport = tester.generateReport();
        if (partialReport.summary.totalTests > 0) {
            tester.saveReport(partialReport);
        }
        
        throw error;
    }
}

// Export for use in other scripts
export { CookieTester, runCookieTests };

// Run tests if this script is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
    runCookieTests()
        .then(report => {
            console.log(`\n🎉 All tests completed successfully!`);
            process.exit(0);
        })
        .catch(error => {
            console.error(`\n💥 Test suite failed:`, error.message);
            process.exit(1);
        });
}