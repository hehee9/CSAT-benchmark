import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root,
  server: { middlewareMode: true },
  optimizeDeps: { noDiscovery: true }
})

const { applyTimeLimit } = await server.ssrLoadModule('/src/utils/timeLimit.js')
const { calculateOverallScore, getCostData } = await server.ssrLoadModule('/src/utils/dataTransform.js')
const { transformToHeatmapData } = await server.ssrLoadModule('/src/utils/heatmapTransform.js')
const { transformToChoiceData } = await server.ssrLoadModule('/src/utils/choiceTransform.js')

const sections = [
  {
    target: '국어/공통',
    subject: '국어',
    section: '공통',
    group: '국어',
    kind: 'common',
    questions: 2,
    max_points: 2
  },
  ...['화작', '언매'].map(section => ({
    target: `국어/${section}`,
    subject: '국어',
    section,
    group: '국어',
    kind: 'elective',
    questions: 2,
    max_points: 2
  }))
]
const exam = { sections }
const data = sections.map(section => ({
  subject: section.subject,
  section: section.section,
  model_name: 'model',
  score: 2,
  total_points: 2,
  correct_count: 2,
  price: { input: 1, output: 2 },
  results: [1, 2].map(question_number => ({
    question_number,
    points: 1,
    is_correct: true,
    answer_status: 'answered',
    extracted_answer: 1,
    correct_answer: 1,
    provider_stop_reason: 'stop'
  }))
}))
const tokenUsage = {
  model: {
    sections: Object.fromEntries(sections.map((section, index) => [
      `국어-${section.section}`,
      { input_tokens: 10, output_tokens: index ? 2000 : 3800 }
    ]))
  }
}
const args = {
  data,
  tokenUsage,
  models: ['model', 'missing'],
  modelPerformance: { models: { model: { tokensPerSecond: 1 } } },
  exam
}

const before = JSON.stringify(args)
const result = applyTimeLimit(args)
assert.equal(JSON.stringify(args), before)
assert.deepEqual(result.models, ['model'])
assert.deepEqual(result.data.map(row => row.score), [2, 1, 1])
assert.equal(result.data[1].results[1].answer_status, 'timeout')
assert.equal(result.data[1].results[1].provider_stop_reason, null)
assert.equal(result.tokenUsage.model.total_output_tokens, 5800)

const score = calculateOverallScore(result.data, 'model', { exam, scoreBasis: 'raw' })
assert.equal(score.total, 4)
const cost = getCostData(result.data, [score], result.tokenUsage, [], { exam, scoreBasis: 'raw' })
assert.equal(cost[0].outputTokens, 5800)

const heatmap = transformToHeatmapData(result.data, '국어', '화작')
assert.equal(heatmap[2].model.answerStatus, 'timeout')
assert.equal(transformToChoiceData(heatmap, result.models, '국어', '화작')[1].totalModels, 0)

const slowUsage = structuredClone(tokenUsage)
slowUsage.model.sections['국어-공통'].output_tokens = 9600
const slow = applyTimeLimit({ ...args, tokenUsage: slowUsage })
assert.deepEqual(slow.data.map(row => row.score), [1, 0, 0])
assert.equal(slow.tokenUsage.model.sections['국어-화작'].input_tokens, 0)
assert.equal(slow.tokenUsage.model.sections['국어-화작'].output_tokens, 0)
assert.equal(calculateOverallScore(slow.data, 'model', { exam, scoreBasis: 'raw' })
  .sectionScores.find(section => section.section === '화작').noAnswer, false)

const missingUsage = structuredClone(tokenUsage)
delete missingUsage.model.sections['국어-언매'].output_tokens
assert.deepEqual(applyTimeLimit({ ...args, tokenUsage: missingUsage }).models, [])

const explorationSection = {
  target: '탐구/생명과학',
  subject: '생명과학',
  section: '탐구',
  group: '탐구',
  kind: 'subject',
  questions: 20,
  max_points: 100
}
const explorationExam = { sections: [explorationSection] }
const explorationData = [{
  subject: explorationSection.subject,
  section: explorationSection.section,
  model_name: '탐구 모델',
  score: 90,
  total_points: 100,
  total_questions: 20,
  correct_count: 18,
  price: { input: 1, output: 2 },
  token_usage: {
    input_tokens: 16000,
    output_tokens: 144000,
    total_tokens: 160000
  },
  results: Array.from({ length: 20 }, (_, index) => {
    const question_number = index + 1
    return {
      question_number,
      points: 5,
      is_correct: question_number > 2,
      answer_status: 'answered',
      extracted_answer: question_number,
      correct_answer: question_number > 2 ? question_number : question_number + 1,
      provider_stop_reason: 'stop'
    }
  })
}]
const explorationArgs = {
  data: explorationData,
  tokenUsage: {
    '탐구 모델': {
      sections: {
        '생명과학': {
          input_tokens: 16000,
          output_tokens: 144000,
          total_tokens: 160000
        }
      }
    }
  },
  models: ['탐구 모델'],
  modelPerformance: { models: { '탐구 모델': { tokensPerSecond: 50 } } },
  exam: explorationExam
}

const explorationResult = applyTimeLimit(explorationArgs)
const explorationRow = explorationResult.data[0]
assert.deepEqual(explorationResult.models, ['탐구 모델'])
assert.equal(explorationRow.results.filter(question => question.answer_status === 'answered').length, 12)
assert.equal(explorationRow.results.filter(question => question.answer_status === 'timeout').length, 8)
assert.ok(explorationRow.results.slice(0, 12).every(question => question.answer_status === 'answered'))
assert.ok(explorationRow.results.slice(12).every(question => question.answer_status === 'timeout'))
assert.equal(explorationRow.score, 50)
assert.equal(explorationRow.correct_count, 10)
assert.equal(explorationRow.token_usage.input_tokens, 16000)
assert.equal(explorationRow.token_usage.output_tokens, 90000)
assert.equal(explorationResult.tokenUsage['탐구 모델'].sections['생명과학'].input_tokens, 16000)
assert.equal(explorationResult.tokenUsage['탐구 모델'].total_output_tokens, 90000)

const explorationScore = calculateOverallScore(explorationResult.data, '탐구 모델', {
  exam: explorationExam,
  scoreBasis: 'raw'
})
assert.equal(explorationScore.total, 50)
const explorationCost = getCostData(
  explorationResult.data,
  [explorationScore],
  explorationResult.tokenUsage,
  [],
  {
    exam: explorationExam,
    scoreBasis: 'raw',
    modelPerformance: explorationArgs.modelPerformance
  }
)[0]
assert.equal(explorationCost.inputPrice, 1)
assert.equal(explorationCost.outputPrice, 2)
assert.equal(explorationCost.inputTokens, 16000)
assert.equal(explorationCost.outputTokens, 90000)
assert.equal(explorationCost.totalCost, 0.196)
assert.equal(explorationCost.tokensPerSecond, 50)
assert.equal(explorationCost.estimatedSeconds, 1800)

await server.close()
