import type {
  ActKind,
  Chapter,
  ConnectionKind,
  Coverage,
  SceneStatus,
} from '../types'

export const ACT_LABELS: Record<ActKind, string> = {
  qi: '起',
  cheng: '承',
  zhuan: '转',
  he: '合',
}

export const ACT_ORDER: ActKind[] = ['qi', 'cheng', 'zhuan', 'he']

export const STATUS_LABELS: Record<SceneStatus, string> = {
  empty: '空白',
  outlined: '大纲完成',
  drafted: '雏形完成',
  written: '正文完成',
}

export const STATUS_ORDER: SceneStatus[] = ['empty', 'outlined', 'drafted', 'written']

export const COVERAGE_LABELS: Record<Coverage, string> = {
  full: '整场',
  partial: '部分',
  cross: '跨章',
}

export const CONNECTION_LABELS: Record<ConnectionKind, string> = {
  causal: '因果推动',
  character: '人物交汇',
  theme: '主题对位',
  reveal: '反转揭示',
  time: '时间交叠',
  foreshadow: '伏笔回收',
}

export const CONNECTION_COLORS: Record<ConnectionKind, string> = {
  causal: '#8a4f3d',
  character: '#4f7cac',
  theme: '#7d8a6a',
  reveal: '#9a5b74',
  time: '#b07d3a',
  foreshadow: '#6d5a8c',
}

export const CHAPTER_STATUS_LABELS: Record<Chapter['status'], string> = {
  draft: '草稿',
  revise: '修订',
  final: '定稿',
}