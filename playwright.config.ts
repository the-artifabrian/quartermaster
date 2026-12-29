import { defineConfig, devices } from '@playwright/test'
import 'dotenv/config'

const PORT = process.env.PORT || '3000'
export default defineConfig({
	testDir: './tests/e2e',
	timeout: 15 * 1000,
	expect: {
		timeout: 5 * 1000,
	},
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 0,
	// GitHub's runners for public repos have 4 vCPUs.
	workers: process.env.CI ? 4 : undefined,
	reporter: process.env.CI
		? process.env.PLAYWRIGHT_SHARD === '1'
			? [['list'], ['blob']]
			: [['list'], ['html', { open: 'never' }]]
		: 'html',
	use: {
		baseURL: `http://localhost:${PORT}/`,
		trace: 'on-first-retry',
	},

	projects: [
		{
			name: 'chromium',
			use: {
				...devices['Desktop Chrome'],
			},
		},
	],

	webServer: {
		command: process.env.CI ? 'bun run start:mocks' : 'bun run dev',
		port: Number(PORT),
		timeout: 60 * 1000,
		// A CI-mode run must never attach to a dev server and its database.
		reuseExistingServer: !process.env.CI,
		stdout: 'pipe',
		stderr: 'pipe',
		env: {
			PORT,
			NODE_ENV: 'test',
			// `start:mocks` runs in production mode, which requires APP_ORIGIN.
			APP_ORIGIN: `http://localhost:${PORT}`,
			// A made-up Team ID so the apple-app-site-association file is served.
			APPLE_TEAM_ID: 'ABCDE12345',
			// Never the developer's real key: requests with this one get canned
			// answers from tests/mocks/anthropic.ts (E2E_ANTHROPIC_KEY).
			ANTHROPIC_API_KEY: 'e2e-mock-anthropic-key',
		},
	},
})
