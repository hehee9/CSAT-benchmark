/**
 * @file QuestionHeatmap.jsx
 * @brief 문항별 정답/오답 히트맵 컴포넌트
 */

import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getModelColor, getHeatmapColor } from '@/utils/colorUtils'
import { useTheme } from '@/hooks/useTheme'
import { getQuestionNumbers, calculateModelAccuracy } from '@/utils/heatmapTransform'
import { useExportImage, README_EXPORT_WIDTH } from '@/hooks/useExportImage'
import { BenchmarkNote, ExportButton, NoWebSearchBadge, TestEnvCaption } from '@/components/common'
import { formatModelDisplayName } from '@/utils/modelMeta'

/** @brief 내보내기 이미지의 데이터 행 높이(px) */
const EXPORT_ROW_HEIGHT = 48
/** @brief 내보내기 이미지의 머리 행 높이(px) */
const EXPORT_HEAD_HEIGHT = 48
/** @brief 내보내기 이미지의 문항 열 최소·최대 폭(px) */
const EXPORT_QUESTION_MIN_WIDTH = 48
const EXPORT_QUESTION_MAX_WIDTH = 64
/** @brief 문항 수가 적을 때 머리말·범례가 지나치게 좁아지지 않도록 보장할 내보내기 최소 폭(px) */
const EXPORT_MIN_WIDTH = 960
/** @brief 모델명·정답 수 열에서 측정한 글자 폭에 더할 여유 폭(px) */
const EXPORT_TEXT_GAP = 16
/** @brief 문항 열에서 측정한 글자 폭에 더할 여유 폭(px) */
const EXPORT_QUESTION_GAP = 8
/** @brief 표 외곽 테두리 좌우 합(px) */
const FRAME_BORDER_WIDTH = 2

/**
 * @brief 문항별 정답률 계산
 * @param {Object} data - 히트맵 데이터
 * @param {Array<string>} models - 모델 목록
 * @param {number} questionNumber - 문항 번호
 * @return {number} 정답률 (0-100)
 */
function _calculateQuestionAccuracy(data, models, questionNumber) {
  let correct = 0
  let total = 0
  models.forEach(model => {
    const cell = data[questionNumber]?.[model]
    if (cell !== undefined) {
      total++
      if (cell.isCorrect) correct++
    }
  })
  return total > 0 ? (correct / total) * 100 : 0
}

/**
 * @brief 정답률에 따른 그라데이션 배경색 반환
 * @param {number} accuracy - 정답률 (0-100)
 * @param {boolean} darkMode - 다크모드 여부
 * @return {string} HSL 색상 문자열
 */
function _getAccuracyColor(accuracy, darkMode) {
  // 0% = 빨강(hue 0), 100% = 초록(hue 120)
  // 자연스러운 그라데이션: 빨강 → 주황 → 노랑 → 연두 → 초록
  const hue = (accuracy / 100) * 120
  const lightness = darkMode ? 40 : 70
  return `hsl(${hue}, 50%, ${lightness}%)`
}

/** @description Check whether a heatmap cell represents a refused response */
function _isRefusalCell(cell) {
  return cell?.answerStatus === 'refusal' || cell?.extractedAnswer === -2
}

/** @description 정오표와 범례에 쓰는 시간 초과 표시 */
function _TimeoutMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 text-amber-950 dark:text-amber-50" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" />
    </svg>
  )
}

/**
 * @brief 정답 선지 표시 문자열 생성
 * @param {number|number[]|null} correctAnswer - 공식 정답 또는 복수 정답
 * @return {number|string|null} 화면에 표시할 정답
 */
function _formatCorrectAnswer(correctAnswer) {
  return Array.isArray(correctAnswer) ? correctAnswer.join(', ') : correctAnswer
}

/** @description Format an answer value for compact heatmap cells */
function _formatAnswer(cell, t) {
  if (_isRefusalCell(cell)) return t('heatmap.refusalShort')
  if (cell?.extractedAnswer === -1) return '-'
  return cell?.extractedAnswer ?? '-'
}

/**
 * @brief 열에 속한 셀 내용이 한 줄로 들어가는 최대 셀 폭 측정
 * @param {HTMLElement} element - 내보내기 대상 요소
 * @param {string} column - 셀의 data-heatmap-col 값
 * @return {number} 패딩과 테두리를 포함한 최대 셀 폭(px)
 */
function _measureColumnWidth(element, column) {
  const range = document.createRange()
  let maxWidth = 0
  element.querySelectorAll(`[data-heatmap-col="${column}"]`).forEach(cell => {
    range.selectNodeContents(cell)
    const style = getComputedStyle(cell)
    const boxWidth = range.getBoundingClientRect().width
      + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
    maxWidth = Math.max(maxWidth, boxWidth)
  })
  return Math.ceil(maxWidth)
}

/**
 * @brief 내보내기용 열 폭을 측정해 표와 이미지 폭을 일치시키는 레이아웃 적용
 * @description 모델명과 정답 수는 한 줄에 들어가는 폭을 쓰고, 문항 열은 기본 내보내기 폭을
 * 채우도록 늘리되 최소·최대 폭 안에서 정한다. 이미지 폭은 표 폭과 정확히 같게 맞춘다.
 * @param {HTMLElement} element - 내보내기 대상 요소
 * @param {number} questionCount - 문항 수
 * @return {function} CSS 변수 복원 함수
 */
function _applyExportLayout(element, questionCount) {
  const modelWidth = _measureColumnWidth(element, 'model') + EXPORT_TEXT_GAP
  const summaryWidth = _measureColumnWidth(element, 'summary') + EXPORT_TEXT_GAP
  const questionMinWidth = Math.max(
    EXPORT_QUESTION_MIN_WIDTH,
    _measureColumnWidth(element, 'question') + EXPORT_QUESTION_GAP
  )
  const fixedWidth = modelWidth + summaryWidth + FRAME_BORDER_WIDTH
  const fillWidth = Math.floor((README_EXPORT_WIDTH - fixedWidth) / questionCount)
  const questionWidth = Math.max(
    questionMinWidth,
    Math.min(EXPORT_QUESTION_MAX_WIDTH, fillWidth),
    Math.ceil((EXPORT_MIN_WIDTH - fixedWidth) / questionCount)
  )
  const exportWidth = fixedWidth + questionWidth * questionCount

  element.style.setProperty('--heatmap-model-width', `${modelWidth}px`)
  element.style.setProperty('--heatmap-question-width', `${questionWidth}px`)
  element.style.setProperty('--heatmap-summary-width', `${summaryWidth}px`)
  element.style.width = `${exportWidth}px`
  element.style.minWidth = `${exportWidth}px`

  return () => {
    element.style.removeProperty('--heatmap-model-width')
    element.style.removeProperty('--heatmap-question-width')
    element.style.removeProperty('--heatmap-summary-width')
  }
}

/**
 * @brief 문항별 정답/오답 히트맵 컴포넌트
 * @param {Object} props - { data, models, title, subjectName, modelMetadata }
 * @param {Object} props.data - { questionNumber: { modelName: { isCorrect, points } } }
 * @param {Array<string>} props.models - 표시할 모델 목록
 * @param {string} props.title - 차트 제목
 * @param {string} props.subjectName - 내보내기 파일명용 과목명
 */
export default function QuestionHeatmap({ data, models, title, subjectName, modelMetadata = {} }) {
  const { t } = useTranslation()
  const { isDark: darkMode } = useTheme()
  const [showAnswerNumbers, setShowAnswerNumbers] = useState(false)
  const questions = useMemo(() => getQuestionNumbers(data), [data])
  const prepareExport = useCallback(
    element => _applyExportLayout(element, questions.length),
    [questions.length]
  )
  const { ref, exportImage, isExporting } = useExportImage({
    exportWidth: README_EXPORT_WIDTH,
    exportProfile: 'questionHeatmap',
    prepareExport
  })

  if (!data || !models?.length || !questions.length) {
    return (
      <div className="flex items-center justify-center h-48 text-gray-500 dark:text-gray-400">
        {t('common.noData')}
      </div>
    )
  }

  // 내보내기 중에는 _applyExportLayout이 측정한 CSS 변수 폭과 고정 행 높이를 쓴다
  const modelColumnStyle = isExporting
    ? { width: 'var(--heatmap-model-width)', minWidth: 'var(--heatmap-model-width)' }
    : { width: 144, minWidth: 144 }
  const questionColumnStyle = isExporting
    ? { width: 'var(--heatmap-question-width)', minWidth: 'var(--heatmap-question-width)' }
    : { width: 32, minWidth: 32 }
  const summaryColumnStyle = isExporting
    ? { width: 'var(--heatmap-summary-width)', minWidth: 'var(--heatmap-summary-width)' }
    : { width: 80, minWidth: 80 }
  const exportHeadStyle = isExporting
    ? { height: EXPORT_HEAD_HEIGHT, display: 'flex', alignItems: 'center' }
    : null
  const exportRowStyle = isExporting
    ? { height: EXPORT_ROW_HEIGHT, display: 'flex', alignItems: 'center' }
    : null
  const exportCenterStyle = isExporting ? { justifyContent: 'center' } : null
  const timeoutColor = darkMode ? '#854d0e' : '#fde68a'
  const hasTimeout = questions.some(q => models.some(model => data[q][model]?.answerStatus === 'timeout'))

  return (
    <div ref={ref} className="w-full">
      {/* 모바일에서는 제목이 첫 줄 전체를 쓰고, 배지 줄 오른쪽에 버튼을 둔다 */}
      <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
        <div className="contents sm:col-start-1 sm:row-start-1 sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-x-3 sm:gap-y-1.5">
          {title && (
            <h3 className="export-role-title col-span-2 row-start-1 text-xl font-semibold text-gray-800 dark:text-gray-200">{title}</h3>
          )}
          <NoWebSearchBadge className="col-start-1 row-start-2 mt-1.5 self-center justify-self-start sm:mt-0" />
        </div>
        <TestEnvCaption className="col-span-2 col-start-1 row-start-3 mt-1.5 sm:col-span-1 sm:row-start-2" />
        {/* 내보내기 이미지에서는 워터마크를 머리말 아래쪽, 표 오른쪽 끝에 맞춘다 */}
        <div className={`col-start-2 row-start-2 mt-1.5 flex items-start gap-2 sm:row-span-2 sm:row-start-1 sm:mt-0 ${isExporting ? 'self-end' : ''}`}>
          <span className="export-role-watermark hidden text-base leading-tight text-gray-400" data-export-show="true">Github/hehee9</span>
          <button
            className={`whitespace-nowrap px-3 py-1.5 text-sm rounded-lg transition-colors ${
              showAnswerNumbers
                ? 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
                : 'bg-blue-500 text-white hover:bg-blue-600'
            }`}
            onClick={() => setShowAnswerNumbers(!showAnswerNumbers)}
            data-export-hide="true"
          >
            {showAnswerNumbers ? t('heatmap.showOX') : t('heatmap.showAnswer')}
          </button>
          <ExportButton
            onClick={() => exportImage(`${t('export.heatmap')}_${subjectName || t('common.all')}.png`)}
            exportKey="question-heatmap"
          />
        </div>
      </div>
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg overflow-x-auto">
        <div className="min-w-max">
          {/* 헤더 행 */}
          <div className="flex border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700">
            <div
              className="export-role-table-head w-36 p-2 font-semibold text-sm text-gray-700 dark:text-gray-300 shrink-0"
              style={{ ...modelColumnStyle, ...exportHeadStyle }}
              data-heatmap-col="model"
            >
              {t('table.model')}
            </div>
            {questions.map(q => (
              <div
                key={q}
                className="export-role-table-head w-8 p-1 text-center text-xs font-medium text-gray-600 dark:text-gray-400 shrink-0"
                style={{ ...questionColumnStyle, ...exportHeadStyle, ...exportCenterStyle }}
                data-heatmap-col="question"
              >
                {q}
              </div>
            ))}
            <div
              className="export-role-table-head w-20 p-2 text-center font-semibold text-sm text-gray-700 dark:text-gray-300 shrink-0"
              style={{ ...summaryColumnStyle, ...exportHeadStyle, ...exportCenterStyle }}
              data-heatmap-col="summary"
            >
              {t('heatmap.correctCount')}
            </div>
          </div>

          {/* 데이터 행 */}
          {models.map(model => {
            const accuracy = calculateModelAccuracy(data, model)
            return (
              <div
                key={model}
                className="flex items-center border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                <div
                  className={`export-role-table-model w-36 p-2 text-xs shrink-0 text-gray-800 dark:text-gray-200 ${isExporting ? 'whitespace-nowrap' : 'truncate'}`}
                  style={{
                    ...modelColumnStyle,
                    ...exportRowStyle,
                    borderLeft: `3px solid ${getModelColor(model)}`
                  }}
                  data-heatmap-col="model"
                  title={formatModelDisplayName(model)}
                >
                  {formatModelDisplayName(model)}
                </div>
                {questions.map(q => {
                  const cell = data[q]?.[model]
                  const isTimeout = cell?.answerStatus === 'timeout'
                  const isRefusal = _isRefusalCell(cell)
                  const bgColor = isTimeout
                    ? timeoutColor
                    : isRefusal
                    ? (darkMode ? '#581c87' : '#d8b4fe')
                    : getHeatmapColor(cell?.isCorrect, cell?.points, darkMode)
                  const cellTitle = cell?.isCorrect === undefined
                    ? `${formatModelDisplayName(model)} - ${t('heatmap.question')} ${q}: ${t('common.noData')}`
                    : isRefusal || isTimeout
                    ? `${formatModelDisplayName(model)} - ${t('heatmap.question')} ${q}: ${t(isTimeout ? 'heatmap.timeout' : 'heatmap.refusal')} (${cell.points}${t('common.points')}) - ${t('heatmap.answer')}: ${_formatCorrectAnswer(cell.correctAnswer)}`
                    : cell?.isCorrect
                    ? `${formatModelDisplayName(model)} - ${t('heatmap.question')} ${q}: ${t('heatmap.correct')} (${cell.points}${t('common.points')}) - ${t('heatmap.yourAnswer')}: ${cell.extractedAnswer}`
                    : `${formatModelDisplayName(model)} - ${t('heatmap.question')} ${q}: ${t('heatmap.incorrect')} (${cell.points}${t('common.points')}) - ${t('heatmap.yourAnswer')}: ${cell.extractedAnswer}, ${t('heatmap.answer')}: ${_formatCorrectAnswer(cell.correctAnswer)}`
                  return (
                    <div
                      key={q}
                      className="export-role-table-value w-8 h-8 flex items-center justify-center text-xs shrink-0 border-r border-gray-50 dark:border-gray-700"
                      style={{ ...questionColumnStyle, ...exportRowStyle, ...exportCenterStyle, backgroundColor: bgColor }}
                      data-heatmap-col="question"
                      title={cellTitle}
                    >
                      {isTimeout ? (
                        <span role="img" aria-label={cellTitle}><_TimeoutMark /></span>
                      ) : showAnswerNumbers ? (
                        // 답 번호 모드: 숫자 표시
                        <span className={`export-role-value font-bold text-xs ${darkMode ? 'text-gray-100' : 'text-gray-800'}`}>
                          {_formatAnswer(cell, t)}
                        </span>
                      ) : (
                        // O/X 모드
                        <>
                          {isRefusal && (
                            <span className={`export-role-value font-bold text-xs ${darkMode ? 'text-gray-100' : 'text-purple-900'}`}>
                              {t('heatmap.refusalShort')}
                            </span>
                          )}
                          {cell?.isCorrect === true && (
                            <span className={`export-role-value font-bold ${darkMode ? 'text-gray-100' : 'text-gray-800'}`}>○</span>
                          )}
                          {cell?.isCorrect === false && !isRefusal && (
                            <span className={`export-role-value font-bold ${darkMode ? 'text-gray-100' : 'text-gray-800'}`}>✕</span>
                          )}
                        </>
                      )}
                    </div>
                  )
                })}
                <div
                  className={`export-role-table-value w-20 p-2 text-center text-sm font-medium shrink-0 text-gray-800 dark:text-gray-200 ${isExporting ? 'whitespace-nowrap' : ''}`}
                  style={{ ...summaryColumnStyle, ...exportRowStyle, ...exportCenterStyle }}
                  data-heatmap-col="summary"
                >
                  {accuracy.correct}/{accuracy.total}
                  <span className="export-role-value text-gray-400 dark:text-gray-500 text-xs ml-1">
                    ({accuracy.accuracy.toFixed(0)}%)
                  </span>
                </div>
              </div>
            )
          })}

          {/* 문항별 정답률 행 */}
          <div className="flex items-center border-t-2 border-gray-300 dark:border-gray-600">
            <div
              className="export-role-table-head w-36 p-2 text-xs font-semibold text-gray-700 dark:text-gray-300 shrink-0 bg-gray-100 dark:bg-gray-700"
              style={{ ...modelColumnStyle, ...exportRowStyle }}
              data-heatmap-col="model"
            >
              {/* 내보내기 이미지는 좁은 문항 열에 숫자만 넣고 단위를 머리글로 옮긴다 */}
              {isExporting ? `${t('heatmap.accuracy')} (%)` : t('heatmap.accuracy')}
            </div>
            {questions.map(q => {
              const qAccuracy = _calculateQuestionAccuracy(data, models, q)
              return (
                <div
                  key={q}
                  className="export-role-table-value w-8 h-8 flex items-center justify-center text-xs shrink-0"
                  style={{ ...questionColumnStyle, ...exportRowStyle, ...exportCenterStyle, backgroundColor: _getAccuracyColor(qAccuracy, darkMode) }}
                  data-heatmap-col="question"
                  title={`${t('heatmap.question')} ${q} ${t('heatmap.accuracy')}: ${qAccuracy.toFixed(0)}%`}
                >
                  <span className={`export-role-value font-medium text-xs ${darkMode ? 'text-gray-100' : 'text-gray-800'}`}>
                    {qAccuracy.toFixed(0)}{isExporting ? '' : '%'}
                  </span>
                </div>
              )
            })}
            <div
              className="w-20 shrink-0 bg-gray-100 dark:bg-gray-700"
              style={{ ...summaryColumnStyle, ...exportRowStyle }}
            />
          </div>
        </div>
      </div>

      {/* 범례 */}
      <div className="export-role-legend flex flex-wrap gap-4 mt-4 text-sm text-gray-600 dark:text-gray-400">
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#16a34a' : '#22c55e' }} />
          <span>{t('heatmap.legend.correctHigh')}</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#166534' : '#86efac' }} />
          <span>{t('heatmap.legend.correctLow')}</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#dc2626' : '#ef4444' }} />
          <span>{t('heatmap.legend.incorrectHigh')}</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#991b1b' : '#fca5a5' }} />
          <span>{t('heatmap.legend.incorrectLow')}</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#581c87' : '#d8b4fe' }} />
          <span>{t('heatmap.legend.refusal')}</span>
        </div>
        {hasTimeout && (
          <div className="flex items-center gap-1">
            <div className="rounded" style={{ backgroundColor: timeoutColor }}><_TimeoutMark /></div>
            <span>{t('heatmap.timeout')}</span>
          </div>
        )}
        <div className="flex items-center gap-1">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: darkMode ? '#374151' : '#f0f0f0' }} />
          <span>{t('common.noData')}</span>
        </div>
      </div>
      <BenchmarkNote modelNames={models} modelMetadata={modelMetadata} />
    </div>
  )
}
