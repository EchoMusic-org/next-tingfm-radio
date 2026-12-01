// ============================================================
// 听FM网络电台 —— EchoMusicNext 插件入口
//
// 数据层：云端 data.json 为权威目录（{version, update, fmdata}），本地
//         通过 ctx.io 私有存储缓存原文；每个 UTC 自然日首次激活时检查
//         一次远端版本，仅当远端三段数字版本更高时回写缓存（沿用旧版
//         插件的兜底 + 每日检查机制）。
// 播放层：点台时按电台 id 向 tingfm.net 实时取流地址列表（m3u8 清单优先、
//         其余直链按接口顺序跟随）并预热会话级缓存，入队开播；resolver 把
//         候选列表以 urls 数组整体交给宿主，首个流解码/加载失败时宿主自动
//         切换下一个，全部失败才由宿主提示（loadNextUrl 轮询）。插件不主动
//         探测。直播地址交给宿主引擎直接播放（0.1.10 起支持 HLS 音频直播
//         流），旧宿主的浏览器双路播放与静音占位方案废弃。
// 界面层：页面 QML 只读绑定 ctx.ui.state（fmCatalog / fmSaved）；
//         播放、收藏等动作通过内部命令回到本文件执行。
// 收藏层：插件私有存储（stations）是收藏权威源；向宿主注册收藏提供者，
//         播放栏红心与该存储双向同步，页内增删后 invalidate 让宿主重读。
//
// 注意：宿主插件入口约定为 ES2016（.mjs 由 QJSEngine 以 ES2016 解析），
// 全文件禁止 async/await 与可选 catch 绑定，异步一律使用 Promise 链，
// 等待宿主操作统一走 SDK 的 awaitOperation。
// ============================================================
import { awaitOperation } from 'echo:plugin-sdk'

const DATA_URL = 'https://oss.xt-url.com/EchoMusic/tingfm-radio/data.json'
const STREAM_API = 'https://tingfm.net/wp-json/query/wndt_streams'
// 宿主把曲目 sourceId 自动限定为 "<插件ID>/..."；resolver 与页面都按
// 限定后的身份匹配，本地仅负责 'station/<postId>' 段。
const SOURCE_PREFIX = 'tingfm-radio/station/'
const QUEUE_KEY = 'tingfm-radio'
const QUEUE_TITLE = '网络FM电台'
// 取流接口沿旧版约定要求 Referer 与桌面 Chrome UA
const STREAM_HEADERS = {
  Referer: 'https://tingfm.net/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
}

let ctx = null
// data.json 原文结构：fmdata 为 { 大区: { 地域: { 台名: { id, img } } } }
let fmData = null
let regionGroups = []
let stationById = new Map()
let savedStations = []
let catalogError = ''
// 会话级流地址缓存：postId -> { streams, exp }；streams 为按优先级排序的
// 候选地址列表，exp 为 Unix 秒，空结果不缓存
const streamCache = new Map()
// 注册租约：停用/卸载时宿主统一撤销，这里兜底显式释放
const leases = []
// 收藏存储首次读取 promise：provider 与页面动作共用，避免激活早期用空
// 列表覆盖已存收藏（宿主恢复播放后会立即查询收藏状态）
let savedReady = null
// 收藏提供者句柄：宿主据此把播放栏红心路由到本插件；旧宿主注册失败为 null
let favoriteProvider = null

// ---------------- 激活 ----------------
export function activate(context) {
  ctx = context
  registerServices()
  registerUi()
  ctx.onDispose(() => cleanup())
  // 缓存先行、快速激活：远端更新检查放后台，不阻塞宿主启动
  bootstrap().catch((err) => console.warn('[TingFM] 初始化失败:', message(err)))
}

function registerServices() {
  // 音源解析：宿主对插件曲目调用 resolver，返回的 http(s) 地址（含
  // .m3u8 直播清单）由宿主直接播放；返回 null 表示本次解析不出地址，
  // 交回宿主失败链路（真实故障提示）。
  try {
    leases.push(ctx.player.audioSource.registerResolver('tingfm-station', {
      match: (context) => {
        const sourceId = context && context.track ? String(context.track.sourceId || '') : ''
        return sourceId.indexOf(SOURCE_PREFIX) === 0
      },
      // resolver 回调限时 2500ms：候选列表整体以 urls 交给宿主——首个流解码
      // 或加载失败时宿主自动切换下一个（loadNextUrl），全部失败才向用户提示；
      // 插件不做任何主动探测
      resolve: (context) => {
        const postId = String(context.track.sourceId).substring(SOURCE_PREFIX.length)
        return fetchFmStreams(postId, 2000).then((streams) =>
          streams.length ? { urls: streams } : null)
      },
    }))
  } catch (err) {
    console.warn('[TingFM] 注册音源解析失败:', message(err))
  }

  registerFavoriteProvider()

  // 内部命令：页面 QML 通过 plugin.executeCommand 调用
  ctx.registerCommand('catalog.refresh', () => refreshCatalog().then(() => ({ ok: true })))
  ctx.registerCommand('station.play', (args) => playStation(args ? args.id : ''))
  ctx.registerCommand('station.stop', () => awaitOperation(ctx.player.stop()).then(() => ({ ok: true })))
  ctx.registerCommand('station.save', (args) => saveStation(args ? args.id : ''))
  ctx.registerCommand('station.toggleFavorite', (args) => toggleFavoriteStation(args ? args.id : ''))
  ctx.registerCommand('station.removeSaved', (args) => removeSavedStation(args ? args.id : ''))
}

function registerUi() {
  leases.push(ctx.ui.registerPage('network-fm', 'pages/NetworkFmPage.qml'))
  // 入口挂在首页快捷卡片区：注册即显示，用户可在布局设置中拖拽排序或移除；
  // 点击卡片经 pageId 路由打开电台页
  leases.push(ctx.ui.registerShortcutCard('network-fm', {
    title: '网络FM',
    icon: 'radio',
    pageId: 'network-fm',
    order: 30,
  }))
}

// ---------------- 目录数据层 ----------------
function bootstrap() {
  return ensureSavedLoaded()
    .then(loadCachedCatalog)
    .then(() => {
      buildStationsIndex()
      publishState()
      return checkCatalogUpdate()
    })
    .then(() => {
      buildStationsIndex()
      publishState()
    })
    .catch((err) => {
      console.warn('[TingFM] 目录加载失败:', message(err))
      if (!fmData) catalogError = `加载电台数据失败: ${message(err)}`
      buildStationsIndex()
      publishState()
    })
}

function loadCachedCatalog() {
  return awaitOperation(ctx.io.readValue('catalog'))
    .then((value) => {
      if (value && typeof value.text === 'string') fmData = JSON.parse(value.text)
    })
    .catch((err) => {
      console.warn('[TingFM] 本地目录缓存读取失败:', message(err))
      fmData = null
    })
    .then(() => {
      // 结构不完整视同缺失，走远端兜底
      if (fmData && (!fmData.fmdata || typeof fmData.fmdata !== 'object')) fmData = null
    })
}

function checkCatalogUpdate() {
  let loadedFromRemote = false
  const ensureRemote = fmData
    ? Promise.resolve()
    : fetchRemoteFmData()
        .then((remote) => {
          fmData = remote.cfg
          loadedFromRemote = true
          return writeCatalogCache(remote.text, remote.cfg.version)
        })
  return ensureRemote
    .then(() => readIo('lastUpdateDate', ''))
    .then((last) => {
      if (last === todayStr()) return undefined
      const refresh = loadedFromRemote
        ? Promise.resolve()
        : fetchRemoteFmData()
            .then((remote) => {
              if (remote.cfg.version && compareVersion(remote.cfg.version, fmData.version) > 0) {
                fmData = remote.cfg
                return writeCatalogCache(remote.text, remote.cfg.version)
              }
              return undefined
            })
            .catch(() => {
              // 静默失败，继续使用本地数据
            })
      return refresh.then(() => writeIo('lastUpdateDate', todayStr()))
    })
}

// 手动刷新：绕过每日门限，仍只在远端版本更高时替换
function refreshCatalog() {
  return fetchRemoteFmData()
    .then((remote) => {
      if (fmData && remote.cfg.version && compareVersion(remote.cfg.version, fmData.version) <= 0) {
        notify('info', '电台目录已是最新')
        return undefined
      }
      fmData = remote.cfg
      return writeCatalogCache(remote.text, remote.cfg.version).then(() => {
        buildStationsIndex()
        publishState()
        notify('success', `电台目录已更新${remote.cfg.update ? `（${remote.cfg.update}）` : ''}`)
      })
    })
    .catch((err) => {
      notify('danger', `刷新目录失败: ${message(err)}`)
    })
}

function fetchRemoteFmData() {
  return awaitOperation(ctx.net.request({
    url: DATA_URL,
    responseType: 'text',
    timeoutMs: 15000,
  })).then((res) => {
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
    const cfg = JSON.parse(res.data)
    if (!cfg || !cfg.fmdata || typeof cfg.fmdata !== 'object') throw new Error('云端 fmdata 字段无效')
    return { text: res.data, cfg: cfg }
  })
}

function writeCatalogCache(text, version) {
  // ctx.io 单值上限 1MiB；data.json 约 300KB，正常可直接缓存。
  // 超限时跳过缓存（下次仍走远端），不影响本次浏览。
  if (text.length > 900 * 1024) return Promise.resolve()
  return awaitOperation(ctx.io.writeValue('catalog', { text: text, version: String(version || '') }))
}

// 依据 data.json 构建内存索引：大区 -> 地域 -> 电台；重复 id 取首次出现
function buildStationsIndex() {
  regionGroups = []
  stationById = new Map()
  catalogError = ''
  const fmRoot = fmData && fmData.fmdata
  if (!fmRoot || typeof fmRoot !== 'object') return
  for (const groupName of Object.keys(fmRoot)) {
    const regionsMap = fmRoot[groupName]
    if (!regionsMap || typeof regionsMap !== 'object') continue
    const regions = []
    for (const regionName of Object.keys(regionsMap)) {
      const stationsMap = regionsMap[regionName]
      if (!stationsMap || typeof stationsMap !== 'object') continue
      const stations = []
      for (const title of Object.keys(stationsMap)) {
        const raw = stationsMap[title] || {}
        // id 缺失时以台名兜底；身份统一转字符串
        const id = String(raw.id != null ? raw.id : title)
        const station = { id: id, title: title, coverUrl: String(raw.img || '') }
        stations.push(station)
        if (!stationById.has(id)) stationById.set(id, station)
      }
      regions.push({ name: regionName, stations: stations })
    }
    regionGroups.push({ name: groupName, regions: regions })
  }
}

// ---------------- 收藏 ----------------
// 收藏提供者：宿主播放栏红心只查询/写入插件私有收藏存储。sourcePrefix
// 必须覆盖宿主限定后的曲目来源（tingfm-radio/station/<id>），回调统一
// 返回 {favorite:Boolean}；失败抛错，由宿主提示并保留原持久化状态。
function registerFavoriteProvider() {
  try {
    favoriteProvider = ctx.player.favorites.registerProvider('radio', {
      sourcePrefix: SOURCE_PREFIX,
      getState: (args) => favoriteState(args),
      setState: (args) => setFavoriteState(args),
    })
    if (!favoriteProvider) console.warn('[TingFM] 收藏提供者注册被宿主拒绝')
    else leases.push(favoriteProvider)
  } catch (err) {
    // 旧宿主没有 player.favorites：收藏仍在插件页可用，仅缺少播放栏联动
    console.warn('[TingFM] 注册收藏提供者失败:', message(err))
  }
}

// 宿主限定身份 -> 本地电台 id；非本插件曲目返回空串
function stationIdOf(sourceId) {
  const text = String(sourceId || '')
  return text.indexOf(SOURCE_PREFIX) === 0 ? text.substring(SOURCE_PREFIX.length) : ''
}

function favoriteState(args) {
  const track = args && args.track ? args.track : {}
  const id = stationIdOf(track.sourceId)
  if (!id) return Promise.reject(new Error('无法识别该电台'))
  return ensureSavedLoaded().then(() => ({ favorite: savedStations.some((s) => s.id === id) }))
}

function setFavoriteState(args) {
  const track = args && args.track ? args.track : {}
  const id = stationIdOf(track.sourceId)
  if (!id) return Promise.reject(new Error('无法识别该电台'))
  return ensureSavedLoaded()
    .then(() => applyFavorite(id, !!(args && args.favorite)))
    .then(() => ({ favorite: savedStations.some((s) => s.id === id) }))
    .catch((err) => {
      throw new Error(`收藏保存失败: ${message(err)}`)
    })
}

// 把本地收藏写成目标值并持久化；失败回滚内存（保留原 addedAt）后抛出
function applyFavorite(id, favorite) {
  const index = savedStations.findIndex((s) => s.id === id)
  const wasSaved = index >= 0
  if (favorite === wasSaved) return Promise.resolve()
  const previous = wasSaved ? savedStations[index] : null
  if (favorite) savedStations.push({ id: id, addedAt: Date.now() })
  else savedStations.splice(index, 1)
  return persistSavedStations().catch((err) => {
    if (favorite) savedStations = savedStations.filter((s) => s.id !== id)
    else savedStations.splice(index, 0, previous)
    publishState()
    throw err
  })
}

// 页面侧改动收藏后通知宿主重读该曲目状态（未注册提供者时静默跳过）
function invalidateFavorite(postId) {
  if (!favoriteProvider) return
  try {
    favoriteProvider.invalidate(SOURCE_PREFIX + String(postId || ''))
  } catch (err) {
    console.warn('[TingFM] 收藏状态同步失败:', message(err))
  }
}

// 收藏存储就绪：首次读取只执行一次，provider 与页面动作都等它完成
function ensureSavedLoaded() {
  if (!savedReady) savedReady = loadSavedStations()
  return savedReady
}

function loadSavedStations() {
  return awaitOperation(ctx.io.readValue('stations'))
    .then((rows) => {
      // 收藏项格式沿用旧版：[{id, addedAt}]，不保存流地址；元数据由目录实时解析
      savedStations = Array.isArray(rows)
        ? rows
            .filter((row) => row && row.id != null)
            .map((row) => ({
              id: String(row.id),
              addedAt: typeof row.addedAt === 'number' ? row.addedAt : Date.now(),
            }))
        : []
    })
    .catch((err) => {
      console.warn('[TingFM] 收藏读取失败:', message(err))
      savedStations = []
    })
}

function persistSavedStations() {
  return awaitOperation(ctx.io.writeValue('stations', savedStations)).then(() => publishState())
}

function saveStation(postId) {
  const id = String(postId || '')
  const station = stationById.get(id)
  if (!station) {
    notify('danger', '未找到该电台')
    return Promise.resolve({ saved: false })
  }
  return ensureSavedLoaded().then(() => {
    if (savedStations.some((s) => s.id === id)) {
      notify('info', '该电台已添加')
      return { saved: true }
    }
    return applyFavorite(id, true)
      .then(() => {
        invalidateFavorite(id)
        notify('success', `已添加「${station.title}」`)
        return { saved: true }
      })
      .catch((err) => {
        notify('danger', `收藏保存失败: ${message(err)}`)
        return { saved: false }
      })
  })
}

function toggleFavoriteStation(postId) {
  const id = String(postId || '')
  const station = stationById.get(id)
  if (!station) {
    notify('danger', '未找到该电台')
    return Promise.resolve({ saved: false })
  }
  return ensureSavedLoaded().then(() => {
    const removing = savedStations.some((s) => s.id === id)
    return applyFavorite(id, !removing)
      .then(() => {
        invalidateFavorite(id)
        notify(removing ? 'info' : 'success', `${removing ? '已取消收藏' : '已收藏'}「${station.title}」`)
        return { saved: !removing }
      })
      .catch((err) => {
        notify('danger', `收藏保存失败: ${message(err)}`)
        return { saved: removing }
      })
  })
}

function removeSavedStation(postId) {
  const id = String(postId || '')
  return ensureSavedLoaded().then(() => {
    const before = savedStations.length
    savedStations = savedStations.filter((s) => s.id !== id)
    if (savedStations.length === before) return { ok: true }
    const stopIfPlaying = isPlayingStation(id)
      ? awaitOperation(ctx.player.stop())
      : Promise.resolve()
    return stopIfPlaying
      .then(persistSavedStations)
      .then(() => {
        invalidateFavorite(id)
        return { ok: true }
      })
      .catch((err) => {
        notify('danger', `移除收藏失败: ${message(err)}`)
        return { ok: true }
      })
  })
}

// ---------------- 播放 ----------------
function stationTrack(station) {
  return {
    id: `tingfm-${station.id}`,
    title: station.title || `电台 ${station.id}`,
    artist: '听FM网络电台',
    album: station.title || '',
    cover: station.coverUrl || '',
    sourceId: `station/${station.id}`,
    durationMs: 0,
    data: { kind: 'tingfm-radio' },
  }
}

function isPlayingStation(postId) {
  const snap = ctx.player.snapshot
  const sourceId = snap && snap.track ? String(snap.track.sourceId || '') : ''
  return sourceId === SOURCE_PREFIX + postId
}

function playStation(postId) {
  if (!ctx || !ctx.active) return Promise.resolve({ ok: false })
  const id = String(postId || '')
  if (!id) return Promise.resolve({ ok: false })
  const station = stationById.get(id)
  if (!station) {
    notify('warning', '未找到该电台')
    return Promise.resolve({ ok: false })
  }
  // 取候选流列表后入队开播；resolver 把全部候选以 urls 交给宿主，首个流
  // 失败时宿主自动切换下一个，全部失败才由宿主提示
  return fetchFmStreams(id, 5000)
    .then((streams) => {
      if (!streams.length) {
        notify('warning', '该电台暂无可用直播源')
        return { ok: false }
      }
      console.warn('[TingFM] 点台开播: 候选', streams.length, '个, 首选', hostOf(streams[0]))
      // 单台队列：点台即整队替换并立即播放；宿主经 resolver 取地址后开播
      return awaitOperation(ctx.playlist.replace(QUEUE_KEY, QUEUE_TITLE, [stationTrack(station)], 0))
        .then(() => ({ ok: true }))
        .catch((err) => {
          notify('danger', `播放失败: ${message(err)}`)
          return { ok: false }
        })
    })
    .catch(() => {
      notify('danger', '获取直播源失败，请重试')
      return { ok: false }
    })
}

function fetchFmStreams(postId, timeoutMs) {
  const now = Math.floor(Date.now() / 1000)
  const cached = streamCache.get(postId)
  if (cached && Array.isArray(cached.streams) && cached.streams.length &&
      (typeof cached.exp !== 'number' || cached.exp > now)) {
    return Promise.resolve(cached.streams)
  }
  return awaitOperation(ctx.net.request({
    url: `${STREAM_API}?post_id=${encodeURIComponent(postId)}&in_web=true`,
    responseType: 'json',
    headers: STREAM_HEADERS,
    timeoutMs: timeoutMs,
  })).then((res) => {
    const payload = res.data
    const streams = []
    let exp
    if (payload && payload.status === 1 && payload.data && Array.isArray(payload.data.streams)) {
      // m3u8 清单优先（宿主按 HLS 直播处理），其余直链按接口顺序跟随；
      // 同一地址可能以多种 type 重复出现，按出现顺序去重
      const seen = new Set()
      const withUrl = payload.data.streams.filter((s) => s && s.url)
      const ordered = withUrl.filter((s) => s.type === 'm3u8').concat(
        withUrl.filter((s) => s.type !== 'm3u8'))
      for (const s of ordered) {
        if (!seen.has(s.url)) {
          seen.add(s.url)
          streams.push(String(s.url))
        }
      }
      if (typeof payload.data.exp === 'number') exp = payload.data.exp
    }
    if (streams.length) streamCache.set(postId, { streams: streams, exp: exp })
    return streams
  })
}

// ---------------- 界面状态发布 ----------------
// 页面 QML 只读绑定 plugin.ui.state.fmCatalog / fmSaved
function publishState() {
  if (!ctx || !ctx.active) return
  const groups = regionGroups.map((group) => ({
    name: group.name,
    regions: group.regions.map((region) => ({
      name: region.name,
      stations: region.stations.map((s) => ({ id: s.id, title: s.title, cover: s.coverUrl })),
    })),
  }))
  const saved = savedStations.map((s) => {
    const meta = stationById.get(s.id)
    return { id: s.id, title: meta ? meta.title : `电台 ${s.id}`, cover: meta ? meta.coverUrl : '' }
  })
  ctx.ui.setState({
    fmCatalog: {
      ready: !!fmData,
      update: fmData ? String(fmData.update || '') : '',
      error: catalogError,
      groups: groups,
    },
    fmSaved: saved,
  })
}

// ---------------- 清理与工具 ----------------
function cleanup() {
  while (leases.length) {
    const lease = leases.pop()
    try {
      lease.dispose()
    } catch (ignored) {
      // 租约可能已被宿主在 retire 序列中撤销
    }
  }
  streamCache.clear()
  fmData = null
  regionGroups = []
  stationById = new Map()
  savedStations = []
  savedReady = null
  favoriteProvider = null
  catalogError = ''
  ctx = null
}

function notify(kind, text) {
  try {
    const api = ctx && ctx.toast ? ctx.toast[kind] : null
    if (api) api(text)
  } catch (err) {
    console.warn('[TingFM] 提示发送失败:', message(err))
  }
}

// 简易 semver 比较（x.y.z 三段数字）
function compareVersion(a, b) {
  const pa = String(a || '').split('.').map(Number)
  const pb = String(b || '').split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1
    if ((pa[i] || 0) < (pb[i] || 0)) return -1
  }
  return 0
}

// 日志用：取流地址的 host，避免整串 URL 刷日志
function hostOf(url) {
  const match = String(url || '').match(/^[a-zA-Z]+:\/\/([^\/]+)\//)
  return match ? match[1] : String(url || '').substring(0, 48)
}

function todayStr() {
  return new Date().toISOString().slice(0, 10)
}

function readIo(key, fallback) {
  return awaitOperation(ctx.io.readValue(key)).then(
    (value) => (value === undefined ? fallback : value),
    () => fallback,
  )
}

function writeIo(key, value) {
  return awaitOperation(ctx.io.writeValue(key, value))
}

function message(err) {
  return err && err.message ? err.message : String(err)
}
