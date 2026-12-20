import { _getUsageSectionAliases } from './dataTransform'

const TIME_LIMIT_SECONDS = {
  '국어': 80 * 60,
  '수학': 100 * 60,
  '영어': 70 * 60,
  '한국사': 30 * 60,
  '탐구': 30 * 60
}

/**
 * @description 섹션별 시간 제한을 적용하고 문항 점수를 다시 계산
 * @param {Object} item - 시험 섹션, 결과 행, 토큰 사용량
 * @param {number} available - 해당 섹션에서 사용 가능한 시간(초)
 * @param {number} rate - 초당 생성 토큰 수
 * @return {{row: Object, usage: Object}} 시간 제한이 반영된 결과 행과 토큰 사용량
 */
function _applySectionTimeLimit(item, available, rate) {
  const { row } = item
  const outputTokens = Math.min(item.usage.output_tokens, available * rate)
  const inputTokens = available > 0 ? item.usage.input_tokens : 0
  const sectionUsage = {
    ...item.usage,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens == null ? null : inputTokens + outputTokens
  }

  if (outputTokens === item.usage.output_tokens && (item.usage.output_tokens > 0 || available > 0)) {
    return { row, usage: sectionUsage }
  }

  const sorted = [...row.results].sort((a, b) => a.question_number - b.question_number)
  const completed = item.usage.output_tokens === 0 ? (available > 0 ? sorted.length : 0) :
    Math.min(sorted.length, Math.floor((outputTokens / item.usage.output_tokens) * sorted.length + 1e-10))
  const finished = new Set(sorted.slice(0, completed))
  const results = row.results.map(question => finished.has(question) ? question : {
    ...question,
    answer_status: 'timeout',
    is_correct: false,
    extracted_answer: null,
    provider_stop_reason: null
  })
  const score = results.reduce((sum, question) => sum + (question.is_correct ? question.points : 0), 0)
  const correct_count = results.filter(question => question.is_correct).length
  const updatedRow = { ...row, results, score, correct_count }

  if (row.token_usage) {
    updatedRow.token_usage = {
      ...row.token_usage,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens == null ? null : inputTokens + outputTokens
    }
  }

  return { row: updatedRow, usage: sectionUsage }
}

/** @description 시험 시간 제한을 적용한 모델별 결과 생성 */
export function applyTimeLimit({ data, tokenUsage, models, modelPerformance, exam }) {
  const output = []
  const usageOutput = {}
  const eligible = []

  for (const model of models) {
    const rate = modelPerformance?.models?.[model]?.tokensPerSecond
    const usage = tokenUsage[model]
    if (!Number.isFinite(rate) || rate <= 0 || !usage?.sections) continue
    const rows = data.filter(row => row.model_name === model)
    const sections = exam.sections.map(section => {
      const row = rows.find(item => item.subject === section.subject && item.section === section.section)
      const aliases = _getUsageSectionAliases(section).filter(key =>
        section.kind !== 'elective' || (key !== `${section.group}-공통` && key !== section.group))
      const key = aliases.find(alias => Object.hasOwn(usage.sections, alias))
      return { section, row, key, usage: usage.sections[key] }
    })
    if (sections.some(item => !item.row || !Array.isArray(item.row.results) ||
      !item.row.results.length || !Number.isFinite(item.usage?.output_tokens) || item.usage.output_tokens < 0)) continue

    const commonSeconds = {}
    for (const item of sections) {
      if (item.section.kind === 'common') commonSeconds[item.section.group] = item.usage.output_tokens / rate
    }
    const newSections = {}
    for (const item of sections) {
      const { section, key } = item
      const limit = TIME_LIMIT_SECONDS[section.group]
      const available = section.kind === 'elective'
        ? Math.max(0, limit - commonSeconds[section.group]) : limit
      const updated = _applySectionTimeLimit(item, available, rate)
      newSections[key] = updated.usage
      output.push(updated.row)
    }
    const values = Object.values(newSections)
    const totalInput = values.every(value => Number.isFinite(value.input_tokens))
      ? values.reduce((sum, value) => sum + value.input_tokens, 0) : null
    const totalOutput = values.reduce((sum, value) => sum + value.output_tokens, 0)
    usageOutput[model] = {
      ...usage,
      sections: newSections,
      total_input_tokens: totalInput,
      total_output_tokens: totalOutput,
      total_tokens: totalInput === null ? null : totalInput + totalOutput
    }
    eligible.push(model)
  }
  return { data: output, tokenUsage: usageOutput, models: eligible }
}
