import {
  IconToolArticle,
  IconToolArchive,
  IconToolDownload,
  IconToolIdPhoto,
  IconToolIp,
  IconToolMath,
  IconToolNovel,
  IconToolOcr,
  IconToolPdf,
  IconToolQr,
  IconToolReport,
  type AppIcon,
} from '@/shared/icons'

export type ToolCategory = 'doc' | 'media' | 'utility'

export interface ToolEntry {
  to: string
  icon: AppIcon
  title: string
  sub: string
  badge?: string
  category: ToolCategory
  /** 离线能力标识：完全本地运行、还是需要联网请求 */
  offline: boolean
  /** 仅原生客户端完整支持 */
  nativeOnly?: boolean
  /** 供 ⌘K 命令面板匹配的关键词与别名 */
  keywords: string
}

export const TOOL_CATALOG: ToolEntry[] = [
  {
    to: '/tools/pdf',
    icon: IconToolPdf,
    title: 'PDF 工具箱',
    sub: '合并、页面整理、签名、压缩、加密',
    badge: '9 合 1 · 离线',
    category: 'doc',
    offline: true,
    keywords: 'pdf merge split compress encrypt decrypt watermark signature pages 合并 拆分 压缩 加密 解密 水印 签名',
  },
  {
    to: '/tools/math-notes',
    icon: IconToolMath,
    title: '手写计算',
    sub: '写下算式，自动出答案与函数图像',
    badge: '离线',
    category: 'utility',
    offline: true,
    keywords: 'math notes handwriting calculator plot graph 数学笔记 手写 计算 函数 绘图 方程 矩阵',
  },
  {
    to: '/tools/idphoto',
    icon: IconToolIdPhoto,
    title: '证件照',
    sub: '人脸扶正、抠图换底、6 寸排版打印',
    badge: '本地 AI',
    category: 'media',
    offline: true,
    keywords: 'id photo portrait background cutout 证件照 报名照 抠图 换底色 一寸 二寸 排版',
  },
  {
    to: '/tools/ocr',
    icon: IconToolOcr,
    title: '本地 OCR',
    sub: '拍照或截图取字，点框复制、转文档',
    badge: '本地 AI',
    category: 'doc',
    offline: true,
    keywords: 'ocr text recognize scan screenshot 文字识别 拍照取字 截图',
  },
  {
    to: '/tools/qrcode',
    icon: IconToolQr,
    title: '二维码',
    sub: '六类模板美化生成与扫码识别',
    badge: '离线',
    category: 'utility',
    offline: true,
    keywords: 'qr code barcode scan wifi vcard svg png 二维码 扫码 生成',
  },
  {
    to: '/tools/ip',
    icon: IconToolIp,
    title: 'IP 纯净度检测',
    sub: '查询梯子公网出口、网络类型与风险记录',
    category: 'utility',
    offline: false,
    keywords: 'ip ipv4 ipv6 asn vpn proxy tor 梯子 公网 节点 出口 纯净度 代理 风险 黑名单',
  },
  {
    to: '/tools/article',
    icon: IconToolArticle,
    title: '文章离线',
    sub: '网页正文抓取、图片本地化、转文档 / EPUB',
    badge: 'Markdown / EPUB',
    category: 'doc',
    offline: false,
    keywords: 'article web clipper readability epub markdown 网页 剪藏 文章离线 抓取 微信 CSDN',
  },
  {
    to: '/tools/njust-report',
    icon: IconToolReport,
    title: 'NJUST 报告排版',
    sub: 'txt / md / docx → 南理工规范 Word',
    badge: 'DOCX · 离线',
    category: 'doc',
    offline: true,
    keywords: 'njust report word docx latex 南理工 课程报告 实验报告 论文排版 公式 三线表',
  },
  {
    to: '/tools/fanqie',
    icon: IconToolNovel,
    title: '小说下载',
    sub: '搜书或贴链接下载到本地书架，导出 EPUB',
    badge: 'TXT / EPUB',
    category: 'media',
    offline: false,
    keywords: 'fanqie novel book epub txt legado 下载 小说 书架 番茄 阅读 书源',
  },
  {
    to: '/tools/media',
    icon: IconToolDownload,
    title: '无水印下载',
    sub: '解析公开帖子的原图、动图、视频与正文',
    badge: '多平台',
    category: 'media',
    offline: false,
    keywords: 'media download video douyin bilibili twitter x telegram youtube tiktok instagram cobalt 无水印 视频 音频 长图 动图 图集 长文 抖音 B站 bv',
  },
  {
    to: '/tools/archive',
    icon: IconToolArchive,
    title: '安娜的档案',
    sub: '内置浏览器找书与 EPUB / PDF 直导入库',
    badge: '客户端',
    category: 'doc',
    offline: false,
    nativeOnly: true,
    keywords: 'anna archive ebook epub pdf 安娜的档案 电子书 搜索',
  },
]
