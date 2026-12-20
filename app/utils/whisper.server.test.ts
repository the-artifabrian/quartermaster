import { type FileUpload } from '@mjackson/form-data-parser'
import { describe, expect, test, vi } from 'vitest'

vi.mock('./speech-parse-llm.server.ts', () => ({
	parseSpeechItemsWithLLM: vi.fn(async (text: string) => [
		{ name: text, quantity: '', unit: '' },
	]),
}))

import { transcribeAudio } from './whisper.server.ts'

function fakeAudio(): FileUpload {
	return {
		fieldName: 'audio',
		name: 'clip.webm',
		type: 'audio/webm',
		size: 100,
		arrayBuffer: async () => new ArrayBuffer(100),
	} as unknown as FileUpload
}

function stubGroq(fetchImpl: typeof fetch) {
	vi.stubEnv('GROQ_API_KEY', 'test-key')
	vi.stubGlobal('fetch', vi.fn(fetchImpl))
	return {
		[Symbol.dispose]() {
			vi.unstubAllGlobals()
			vi.unstubAllEnvs()
		},
	}
}

describe('transcribeAudio hallucination filtering', () => {
	test.each(['молоко и яйца', 'γάλα και ψωμί', '牛乳と卵'])(
		'does not reject non-Latin transcript %s as a hallucination',
		async (text) => {
			using _groq = stubGroq(async () => Response.json({ text }))

			const result = await transcribeAudio(fakeAudio())
			expect(result).toMatchObject({ transcription: text })
		},
	)

	test.each(['123!!!', 'thank you.', 'Thanks for watching'])(
		'rejects noise and stock hallucination %s',
		async (text) => {
			using _groq = stubGroq(async () => Response.json({ text }))

			const result = await transcribeAudio(fakeAudio())
			expect(result).toMatchObject({ refundable: false })
		},
	)
})

describe('transcribeAudio timeout handling', () => {
	test('non-DOMException TimeoutError marks refundable: false', async () => {
		using _groq = stubGroq(async () => {
			const timeoutError = new Error('The operation timed out')
			timeoutError.name = 'TimeoutError'
			throw timeoutError
		})
		using _errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

		const result = await transcribeAudio(fakeAudio())
		expect(result).toMatchObject({
			error: 'That took too long to turn into text. Try again.',
			refundable: false,
		})
	})
})
