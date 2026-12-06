import { parse, type Node } from 'acorn'

/**
 * CSP 安全的受控异步 JavaScript 解释器（基于 acorn AST）。
 *
 * 彻底不调用 eval / new Function，因此可在严格 CSP（无 'unsafe-eval'）的
 * Windows Tauri 生产客户端与 Android WebView 中稳定运行 Legado @js: / <js> / {{...}} 规则，
 * 同时天然拦截原型链逃逸（Function / constructor / __proto__）和死循环。
 */

interface AnyNode extends Node {
  [key: string]: unknown
}

const MAX_STEPS = 1_000_000
const INTERPRETED_FN = Symbol('interpretedFn')
const BLOCKED_PROPS = new Set(['__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'])

interface Signal {
  kind: 'return' | 'break' | 'continue'
  value?: unknown
  label?: string
}

const SIGNAL_TAG = Symbol('signal')
interface TaggedSignal extends Signal {
  [SIGNAL_TAG]: true
}

function makeSignal(kind: Signal['kind'], value?: unknown, label?: string): TaggedSignal {
  return { [SIGNAL_TAG]: true, kind, value, label }
}

function isSignal(v: unknown): v is TaggedSignal {
  return typeof v === 'object' && v !== null && SIGNAL_TAG in v
}

interface Env {
  parent: Env | null
  vars: Record<string, unknown>
  consts: Set<string>
  isFunctionScope: boolean
  isRoot?: boolean
}

function createEnv(parent: Env | null, isFunctionScope: boolean, initialVars?: Record<string, unknown>, isRoot = false): Env {
  return {
    parent,
    vars: initialVars ?? Object.create(null),
    consts: new Set(),
    isFunctionScope,
    isRoot,
  }
}

function nearestFunctionEnv(env: Env): Env {
  let cur: Env | null = env
  while (cur && !cur.isFunctionScope) cur = cur.parent
  return cur ?? env
}

function lookupEnv(env: Env, name: string): Env | null {
  let cur: Env | null = env
  while (cur) {
    if (Object.prototype.hasOwnProperty.call(cur.vars, name)) return cur
    cur = cur.parent
  }
  return null
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (typeof v === 'object' || typeof v === 'function')
    && v !== null
    && typeof (v as { then?: unknown }).then === 'function'
}

interface InterpretedCallable {
  (...args: unknown[]): Promise<unknown>
  [INTERPRETED_FN]: {
    invoke: (thisArg: unknown, args: unknown[]) => Promise<unknown>
    isArrow: boolean
  }
}

function isInterpretedCallable(fn: unknown): fn is InterpretedCallable {
  return typeof fn === 'function' && INTERPRETED_FN in fn
}

const FROZEN_BUILTIN_PROTOS = new Set<unknown>([
  Object.prototype,
  Array.prototype,
  String.prototype,
  Number.prototype,
  Boolean.prototype,
  Function.prototype,
  RegExp.prototype,
  Date.prototype,
  Map.prototype,
  Set.prototype,
  Promise.prototype,
  Error.prototype,
])

function safeGet(obj: unknown, key: PropertyKey): unknown {
  if (obj === null || obj === undefined) {
    throw new TypeError(`Cannot read properties of ${String(obj)} (reading '${String(key)}')`)
  }
  if (typeof key === 'string') {
    if (BLOCKED_PROPS.has(key)) return undefined
    if (key === 'constructor' && (typeof obj === 'function' || obj === Function.prototype)) {
      return undefined
    }
  }
  const value = (obj as Record<PropertyKey, unknown>)[key]
  if (value === Function || value === (async function () {}).constructor) {
    return undefined
  }
  return value
}

function safeSet(obj: unknown, key: PropertyKey, value: unknown): unknown {
  if (obj === null || obj === undefined) {
    throw new TypeError(`Cannot set properties of ${String(obj)} (setting '${String(key)}')`)
  }
  if (typeof key === 'string') {
    if (BLOCKED_PROPS.has(key) || key === 'constructor' || key === 'prototype') {
      if (FROZEN_BUILTIN_PROTOS.has(obj) || typeof obj === 'function') return value
    }
  }
  if (FROZEN_BUILTIN_PROTOS.has(obj)) return value
  ;(obj as Record<PropertyKey, unknown>)[key] = value
  return value
}

export interface SandboxJsOptions {
  /** 可读写根作用域（如 result, java, source, cache, cookie, book, Packages 等） */
  scope: Record<string, unknown>
  /** 允许访问的只读纯 JS 标准内置对象 */
  builtins: Record<string, unknown>
  /** 顶层 `this` 指向（默认 scope） */
  thisArg?: unknown
  /** 最大执行步数，防止死循环 */
  maxSteps?: number
}

export async function runAstSandboxedJs(code: string, options: SandboxJsOptions): Promise<unknown> {
  const trimmed = code.trim()
  if (!trimmed) return options.scope.result

  let ast: AnyNode
  try {
    ast = parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      allowHashBang: true,
    }) as unknown as AnyNode
  } catch {
    // 少数 Legado 规则将表达式或对象字面量直接作为脚本（如 `{a:1}`）
    ast = parse(`(${trimmed})`, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    }) as unknown as AnyNode
  }

  const maxSteps = options.maxSteps ?? MAX_STEPS
  let steps = 0
  const tick = () => {
    if (++steps > maxSteps) throw new RangeError('规则脚本执行步数超出安全上限')
  }

  const builtinsEnv = createEnv(null, false, options.builtins)
  const rootEnv = createEnv(builtinsEnv, true, options.scope, true)
  const topThis = options.thisArg ?? options.scope

  function readIdentifier(name: string, env: Env): unknown {
    const found = lookupEnv(env, name)
    if (found) return found.vars[name]
    throw new ReferenceError(`${name} is not defined`)
  }

  function writeIdentifier(name: string, value: unknown, env: Env): unknown {
    const found = lookupEnv(env, name)
    if (found && found !== builtinsEnv) {
      if (found.consts.has(name)) throw new TypeError(`Assignment to constant variable '${name}'`)
      found.vars[name] = value
      return value
    }
    // 未声明变量写入受控 rootScope（兼容 Legado jsLib 中的隐式全局，绝不泄漏到真实 window）
    rootEnv.vars[name] = value
    return value
  }

  function declareVar(name: string, value: unknown, kind: 'var' | 'let' | 'const', env: Env): void {
    const target = kind === 'var' ? nearestFunctionEnv(env) : env
    target.vars[name] = value
    if (kind === 'const') target.consts.add(name)
  }

  async function bindPattern(
    pattern: AnyNode,
    value: unknown,
    env: Env,
    thisVal: unknown,
    declareKind?: 'var' | 'let' | 'const',
  ): Promise<void> {
    switch (pattern.type) {
      case 'Identifier': {
        const name = pattern.name as string
        if (declareKind) declareVar(name, value, declareKind, env)
        else writeIdentifier(name, value, env)
        return
      }
      case 'AssignmentPattern': {
        const nextVal = value === undefined
          ? await evalExpr(pattern.right as AnyNode, env, thisVal)
          : value
        await bindPattern(pattern.left as AnyNode, nextVal, env, thisVal, declareKind)
        return
      }
      case 'ArrayPattern': {
        const elements = pattern.elements as Array<AnyNode | null>
        const arr = value && typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function'
          ? Array.from(value as Iterable<unknown>)
          : []
        for (let i = 0; i < elements.length; i++) {
          const el = elements[i]
          if (!el) continue
          if (el.type === 'RestElement') {
            await bindPattern(el.argument as AnyNode, arr.slice(i), env, thisVal, declareKind)
            break
          }
          await bindPattern(el, arr[i], env, thisVal, declareKind)
        }
        return
      }
      case 'ObjectPattern': {
        const props = pattern.properties as AnyNode[]
        const usedKeys = new Set<PropertyKey>()
        const srcObj = value as Record<PropertyKey, unknown>
        for (const prop of props) {
          if (prop.type === 'RestElement') {
            const rest: Record<PropertyKey, unknown> = {}
            if (srcObj && typeof srcObj === 'object') {
              for (const k of Object.keys(srcObj)) {
                if (!usedKeys.has(k) && !BLOCKED_PROPS.has(k)) rest[k] = safeGet(srcObj, k)
              }
            }
            await bindPattern(prop.argument as AnyNode, rest, env, thisVal, declareKind)
          } else {
            const key = prop.computed
              ? (await evalExpr(prop.key as AnyNode, env, thisVal)) as PropertyKey
              : prop.key && (prop.key as AnyNode).type === 'Identifier'
                ? ((prop.key as AnyNode).name as string)
                : ((prop.key as AnyNode).value as PropertyKey)
            usedKeys.add(key)
            await bindPattern(prop.value as AnyNode, safeGet(srcObj, key), env, thisVal, declareKind)
          }
        }
        return
      }
      case 'MemberExpression': {
        const { obj, prop } = await resolveMember(pattern, env, thisVal)
        safeSet(obj, prop, value)
        return
      }
    }
  }

  function hoistDeclarations(stmts: AnyNode[], fnEnv: Env, thisVal: unknown): void {
    const visitVar = (node: AnyNode | null | undefined) => {
      if (!node || typeof node !== 'object') return
      switch (node.type) {
        case 'FunctionDeclaration': {
          const id = node.id as AnyNode | null
          if (id) {
            fnEnv.vars[id.name as string] = createClosure(node, fnEnv, thisVal)
          }
          return
        }
        case 'VariableDeclaration': {
          if (node.kind === 'var') {
            for (const decl of node.declarations as AnyNode[]) {
              hoistPatternNames(decl.id as AnyNode, fnEnv)
            }
          }
          return
        }
        case 'BlockStatement':
          for (const s of node.body as AnyNode[]) visitVar(s)
          return
        case 'IfStatement':
          visitVar(node.consequent as AnyNode)
          visitVar(node.alternate as AnyNode)
          return
        case 'ForStatement':
          visitVar(node.init as AnyNode)
          visitVar(node.body as AnyNode)
          return
        case 'ForInStatement':
        case 'ForOfStatement':
          visitVar(node.left as AnyNode)
          visitVar(node.body as AnyNode)
          return
        case 'WhileStatement':
        case 'DoWhileStatement':
        case 'LabeledStatement':
          visitVar(node.body as AnyNode)
          return
        case 'SwitchStatement':
          for (const c of node.cases as AnyNode[]) {
            for (const s of c.consequent as AnyNode[]) visitVar(s)
          }
          return
        case 'TryStatement':
          visitVar(node.block as AnyNode)
          if (node.handler) visitVar((node.handler as AnyNode).body as AnyNode)
          visitVar(node.finalizer as AnyNode)
          return
      }
    }
    for (const s of stmts) visitVar(s)
  }

  function hoistPatternNames(pattern: AnyNode | null | undefined, fnEnv: Env): void {
    if (!pattern) return
    switch (pattern.type) {
      case 'Identifier': {
        const name = pattern.name as string
        if (!Object.prototype.hasOwnProperty.call(fnEnv.vars, name)) {
          fnEnv.vars[name] = undefined
        }
        return
      }
      case 'AssignmentPattern':
        hoistPatternNames(pattern.left as AnyNode, fnEnv)
        return
      case 'RestElement':
        hoistPatternNames(pattern.argument as AnyNode, fnEnv)
        return
      case 'ArrayPattern':
        for (const el of pattern.elements as Array<AnyNode | null>) hoistPatternNames(el, fnEnv)
        return
      case 'ObjectPattern':
        for (const prop of pattern.properties as AnyNode[]) {
          hoistPatternNames(prop.type === 'RestElement' ? prop.argument as AnyNode : prop.value as AnyNode, fnEnv)
        }
        return
    }
  }

  function createClosure(fnNode: AnyNode, closureEnv: Env, lexicalThis: unknown): InterpretedCallable {
    const isArrow = fnNode.type === 'ArrowFunctionExpression'
    const params = fnNode.params as AnyNode[]
    const body = fnNode.body as AnyNode
    const fnName = (fnNode.id as AnyNode | null)?.name as string | undefined

    const invoke = async (callThis: unknown, args: unknown[]): Promise<unknown> => {
      tick()
      const fnEnv = createEnv(closureEnv, true)
      const effectiveThis = isArrow ? lexicalThis : (callThis ?? topThis)
      if (!isArrow) {
        fnEnv.vars['arguments'] = args
      }
      if (fnName && fnNode.type === 'FunctionExpression') {
        fnEnv.vars[fnName] = callable
      }
      for (let i = 0; i < params.length; i++) {
        const param = params[i]
        if (param.type === 'RestElement') {
          await bindPattern(param.argument as AnyNode, args.slice(i), fnEnv, effectiveThis, 'var')
          break
        }
        await bindPattern(param, args[i], fnEnv, effectiveThis, 'var')
      }
      if (body.type === 'BlockStatement') {
        const stmts = body.body as AnyNode[]
        hoistDeclarations(stmts, fnEnv, effectiveThis)
        const res = await evalStatements(stmts, fnEnv, effectiveThis, false)
        if (isSignal(res) && res.kind === 'return') return res.value
        return undefined
      }
      return evalExpr(body, fnEnv, effectiveThis)
    }

    const callable = (function (this: unknown, ...args: unknown[]) {
      return invoke(this, args)
    }) as InterpretedCallable
    callable[INTERPRETED_FN] = { invoke, isArrow }
    return callable
  }

  async function evalStatements(
    stmts: AnyNode[],
    env: Env,
    thisVal: unknown,
    trackCompletion: boolean,
  ): Promise<unknown> {
    let completion: unknown = undefined
    for (const stmt of stmts) {
      const res = await evalStmt(stmt, env, thisVal, trackCompletion)
      if (isSignal(res)) return res
      if (trackCompletion && res !== undefined) completion = res
    }
    return completion
  }

  async function evalStmt(
    node: AnyNode,
    env: Env,
    thisVal: unknown,
    trackCompletion: boolean,
    activeLabel?: string,
  ): Promise<unknown> {
    tick()
    switch (node.type) {
      case 'EmptyStatement':
      case 'FunctionDeclaration':
      case 'DebuggerStatement':
        return undefined

      case 'ExpressionStatement':
        return evalExpr(node.expression as AnyNode, env, thisVal)

      case 'BlockStatement': {
        const blockEnv = createEnv(env, false)
        return evalStatements(node.body as AnyNode[], blockEnv, thisVal, trackCompletion)
      }

      case 'VariableDeclaration': {
        const kind = node.kind as 'var' | 'let' | 'const'
        for (const decl of node.declarations as AnyNode[]) {
          const val = decl.init ? await evalExpr(decl.init as AnyNode, env, thisVal) : undefined
          await bindPattern(decl.id as AnyNode, val, env, thisVal, kind)
        }
        return undefined
      }

      case 'ReturnStatement': {
        const value = node.argument ? await evalExpr(node.argument as AnyNode, env, thisVal) : undefined
        return makeSignal('return', value)
      }

      case 'BreakStatement':
        return makeSignal('break', undefined, (node.label as AnyNode | null)?.name as string | undefined)

      case 'ContinueStatement':
        return makeSignal('continue', undefined, (node.label as AnyNode | null)?.name as string | undefined)

      case 'LabeledStatement': {
        const label = (node.label as AnyNode).name as string
        const res = await evalStmt(node.body as AnyNode, env, thisVal, trackCompletion, label)
        if (isSignal(res) && res.kind === 'break' && res.label === label) return undefined
        return res
      }

      case 'IfStatement': {
        const test = await evalExpr(node.test as AnyNode, env, thisVal)
        if (test) return evalStmt(node.consequent as AnyNode, env, thisVal, trackCompletion)
        if (node.alternate) return evalStmt(node.alternate as AnyNode, env, thisVal, trackCompletion)
        return undefined
      }

      case 'SwitchStatement': {
        const disc = await evalExpr(node.discriminant as AnyNode, env, thisVal)
        const switchEnv = createEnv(env, false)
        const cases = node.cases as AnyNode[]
        let matched = false
        let defaultIdx = -1
        for (let i = 0; i < cases.length; i++) {
          const c = cases[i]
          if (!c.test) {
            defaultIdx = i
            continue
          }
          if (!matched) {
            const testVal = await evalExpr(c.test as AnyNode, switchEnv, thisVal)
            if (testVal === disc) matched = true
          }
          if (matched) {
            const res = await evalStatements(c.consequent as AnyNode[], switchEnv, thisVal, trackCompletion)
            if (isSignal(res)) {
              if (res.kind === 'break' && (!res.label || res.label === activeLabel)) return undefined
              return res
            }
          }
        }
        if (!matched && defaultIdx >= 0) {
          for (let i = defaultIdx; i < cases.length; i++) {
            const res = await evalStatements(cases[i].consequent as AnyNode[], switchEnv, thisVal, trackCompletion)
            if (isSignal(res)) {
              if (res.kind === 'break' && (!res.label || res.label === activeLabel)) return undefined
              return res
            }
          }
        }
        return undefined
      }

      case 'WhileStatement': {
        let completion: unknown = undefined
        while (await evalExpr(node.test as AnyNode, env, thisVal)) {
          tick()
          const res = await evalStmt(node.body as AnyNode, env, thisVal, trackCompletion)
          if (isSignal(res)) {
            if (res.kind === 'break' && (!res.label || res.label === activeLabel)) break
            if (res.kind === 'continue' && (!res.label || res.label === activeLabel)) continue
            return res
          }
          if (trackCompletion && res !== undefined) completion = res
        }
        return completion
      }

      case 'DoWhileStatement': {
        let completion: unknown = undefined
        do {
          tick()
          const res = await evalStmt(node.body as AnyNode, env, thisVal, trackCompletion)
          if (isSignal(res)) {
            if (res.kind === 'break' && (!res.label || res.label === activeLabel)) break
            if (res.kind === 'continue' && (!res.label || res.label === activeLabel)) {
              if (!(await evalExpr(node.test as AnyNode, env, thisVal))) break
              continue
            }
            return res
          }
          if (trackCompletion && res !== undefined) completion = res
        } while (await evalExpr(node.test as AnyNode, env, thisVal))
        return completion
      }

      case 'ForStatement': {
        const loopEnv = createEnv(env, false)
        if (node.init) {
          const initNode = node.init as AnyNode
          if (initNode.type === 'VariableDeclaration') {
            await evalStmt(initNode, loopEnv, thisVal, false)
          } else {
            await evalExpr(initNode, loopEnv, thisVal)
          }
        }
        let completion: unknown = undefined
        while (!node.test || (await evalExpr(node.test as AnyNode, loopEnv, thisVal))) {
          tick()
          const iterEnv = createEnv(loopEnv, false)
          const res = await evalStmt(node.body as AnyNode, iterEnv, thisVal, trackCompletion)
          if (isSignal(res)) {
            if (res.kind === 'break' && (!res.label || res.label === activeLabel)) break
            if (res.kind === 'continue' && (!res.label || res.label === activeLabel)) {
              if (node.update) await evalExpr(node.update as AnyNode, loopEnv, thisVal)
              continue
            }
            return res
          }
          if (trackCompletion && res !== undefined) completion = res
          if (node.update) await evalExpr(node.update as AnyNode, loopEnv, thisVal)
        }
        return completion
      }

      case 'ForInStatement': {
        const right = await evalExpr(node.right as AnyNode, env, thisVal)
        if (right === null || right === undefined) return undefined
        const left = node.left as AnyNode
        let completion: unknown = undefined
        for (const key in Object(right)) {
          tick()
          const iterEnv = createEnv(env, false)
          if (left.type === 'VariableDeclaration') {
            const decl = (left.declarations as AnyNode[])[0]
            await bindPattern(decl.id as AnyNode, key, iterEnv, thisVal, left.kind as 'var' | 'let' | 'const')
          } else {
            await bindPattern(left, key, iterEnv, thisVal)
          }
          const res = await evalStmt(node.body as AnyNode, iterEnv, thisVal, trackCompletion)
          if (isSignal(res)) {
            if (res.kind === 'break' && (!res.label || res.label === activeLabel)) break
            if (res.kind === 'continue' && (!res.label || res.label === activeLabel)) continue
            return res
          }
          if (trackCompletion && res !== undefined) completion = res
        }
        return completion
      }

      case 'ForOfStatement': {
        const right = await evalExpr(node.right as AnyNode, env, thisVal)
        if (!right || typeof (right as Iterable<unknown>)[Symbol.iterator] !== 'function') return undefined
        const left = node.left as AnyNode
        let completion: unknown = undefined
        for (const item of right as Iterable<unknown>) {
          tick()
          const iterEnv = createEnv(env, false)
          if (left.type === 'VariableDeclaration') {
            const decl = (left.declarations as AnyNode[])[0]
            await bindPattern(decl.id as AnyNode, item, iterEnv, thisVal, left.kind as 'var' | 'let' | 'const')
          } else {
            await bindPattern(left, item, iterEnv, thisVal)
          }
          const res = await evalStmt(node.body as AnyNode, iterEnv, thisVal, trackCompletion)
          if (isSignal(res)) {
            if (res.kind === 'break' && (!res.label || res.label === activeLabel)) break
            if (res.kind === 'continue' && (!res.label || res.label === activeLabel)) continue
            return res
          }
          if (trackCompletion && res !== undefined) completion = res
        }
        return completion
      }

      case 'TryStatement': {
        let out: unknown = undefined
        try {
          out = await evalStmt(node.block as AnyNode, env, thisVal, trackCompletion)
        } catch (err) {
          if (node.handler) {
            const handler = node.handler as AnyNode
            const catchEnv = createEnv(env, false)
            if (handler.param) {
              await bindPattern(handler.param as AnyNode, err, catchEnv, thisVal, 'let')
            }
            out = await evalStmt(handler.body as AnyNode, catchEnv, thisVal, trackCompletion)
          } else if (!node.finalizer) {
            throw err
          } else {
            await evalStmt(node.finalizer as AnyNode, env, thisVal, false)
            throw err
          }
        }
        if (node.finalizer) {
          const fin = await evalStmt(node.finalizer as AnyNode, env, thisVal, false)
          if (isSignal(fin)) return fin
        }
        return out
      }

      case 'ThrowStatement':
        throw await evalExpr(node.argument as AnyNode, env, thisVal)

      default:
        return evalExpr(node, env, thisVal)
    }
  }

  async function resolveMember(
    node: AnyNode,
    env: Env,
    thisVal: unknown,
  ): Promise<{ obj: unknown; prop: PropertyKey; shortCircuit?: boolean }> {
    const obj = await evalExpr(node.object as AnyNode, env, thisVal)
    if (node.optional && (obj === null || obj === undefined)) {
      return { obj, prop: '', shortCircuit: true }
    }
    const prop = node.computed
      ? ((await evalExpr(node.property as AnyNode, env, thisVal)) as PropertyKey)
      : ((node.property as AnyNode).name as string)
    return { obj, prop }
  }

  async function evalArgs(argNodes: AnyNode[], env: Env, thisVal: unknown): Promise<unknown[]> {
    const args: unknown[] = []
    for (const arg of argNodes) {
      if (arg.type === 'SpreadElement') {
        const iterable = await evalExpr(arg.argument as AnyNode, env, thisVal)
        if (iterable && typeof (iterable as Iterable<unknown>)[Symbol.iterator] === 'function') {
          for (const item of iterable as Iterable<unknown>) args.push(item)
        }
      } else {
        args.push(await evalExpr(arg, env, thisVal))
      }
    }
    return args
  }

  async function callFunction(fn: unknown, thisArg: unknown, args: unknown[]): Promise<unknown> {
    if (typeof fn !== 'function') {
      throw new TypeError(`${String(fn)} is not a function`)
    }
    if (fn === Function || fn === (async function () {}).constructor) {
      throw new TypeError('Function constructor is not allowed in sandbox')
    }
    if (isInterpretedCallable(fn)) {
      return fn[INTERPRETED_FN].invoke(thisArg, args)
    }
    const out = (fn as (...a: unknown[]) => unknown).apply(thisArg, args)
    return isThenable(out) ? await out : out
  }

  async function asyncMergeSort(arr: unknown[], cmp: InterpretedCallable): Promise<unknown[]> {
    if (arr.length <= 1) return arr
    const mid = arr.length >> 1
    const left = await asyncMergeSort(arr.slice(0, mid), cmp)
    const right = await asyncMergeSort(arr.slice(mid), cmp)
    const merged: unknown[] = []
    let i = 0
    let j = 0
    while (i < left.length && j < right.length) {
      const order = Number(await cmp[INTERPRETED_FN].invoke(undefined, [left[i], right[j]]))
      if (order <= 0 || Number.isNaN(order)) merged.push(left[i++])
      else merged.push(right[j++])
    }
    while (i < left.length) merged.push(left[i++])
    while (j < right.length) merged.push(right[j++])
    return merged
  }

  async function asyncStringReplace(
    str: string,
    pattern: unknown,
    replacer: InterpretedCallable,
    replaceAll: boolean,
  ): Promise<string> {
    if (typeof pattern === 'string') {
      if (!replaceAll) {
        const idx = str.indexOf(pattern)
        if (idx < 0) return str
        const rep = String(await replacer[INTERPRETED_FN].invoke(undefined, [pattern, idx, str]))
        return str.slice(0, idx) + rep + str.slice(idx + pattern.length)
      }
      if (!pattern) {
        let out = ''
        for (let i = 0; i <= str.length; i++) {
          out += String(await replacer[INTERPRETED_FN].invoke(undefined, ['', i, str]))
          if (i < str.length) out += str[i]
        }
        return out
      }
      let out = ''
      let cursor = 0
      while (true) {
        const idx = str.indexOf(pattern, cursor)
        if (idx < 0) return out + str.slice(cursor)
        out += str.slice(cursor, idx)
        out += String(await replacer[INTERPRETED_FN].invoke(undefined, [pattern, idx, str]))
        cursor = idx + pattern.length
      }
    }
    if (pattern instanceof RegExp) {
      const flags = replaceAll && !pattern.global ? `${pattern.flags}g` : pattern.flags
      const re = new RegExp(pattern.source, flags)
      let out = ''
      let lastIndex = 0
      while (true) {
        const match = re.exec(str)
        if (!match) break
        out += str.slice(lastIndex, match.index)
        const cbArgs: unknown[] = [...match, match.index, str]
        if (match.groups) cbArgs.push(match.groups)
        out += String(await replacer[INTERPRETED_FN].invoke(undefined, cbArgs))
        lastIndex = match.index + match[0].length
        if (!re.global) break
        if (match[0].length === 0) re.lastIndex++
      }
      return out + str.slice(lastIndex)
    }
    return str
  }

  async function evalMethodCall(obj: unknown, prop: PropertyKey, args: unknown[]): Promise<unknown> {
    // 异步兼容内置数组高阶方法与 String.prototype.replace，使回调内可透明执行异步脚本
    if (Array.isArray(obj) && typeof prop === 'string' && args.length > 0 && isInterpretedCallable(args[0])) {
      const cb = args[0]
      const cbThis = args[1]
      switch (prop) {
        case 'map': {
          const out = new Array(obj.length)
          for (let i = 0; i < obj.length; i++) {
            if (i in obj) out[i] = await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj])
          }
          return out
        }
        case 'flatMap': {
          const out: unknown[] = []
          for (let i = 0; i < obj.length; i++) {
            if (!(i in obj)) continue
            const r = await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj])
            if (Array.isArray(r)) out.push(...r)
            else out.push(r)
          }
          return out
        }
        case 'filter': {
          const out: unknown[] = []
          for (let i = 0; i < obj.length; i++) {
            if (i in obj && (await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj]))) out.push(obj[i])
          }
          return out
        }
        case 'forEach': {
          for (let i = 0; i < obj.length; i++) {
            if (i in obj) await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj])
          }
          return undefined
        }
        case 'find': {
          for (let i = 0; i < obj.length; i++) {
            if (await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj])) return obj[i]
          }
          return undefined
        }
        case 'findIndex': {
          for (let i = 0; i < obj.length; i++) {
            if (await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj])) return i
          }
          return -1
        }
        case 'some': {
          for (let i = 0; i < obj.length; i++) {
            if (i in obj && (await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj]))) return true
          }
          return false
        }
        case 'every': {
          for (let i = 0; i < obj.length; i++) {
            if (i in obj && !(await cb[INTERPRETED_FN].invoke(cbThis, [obj[i], i, obj]))) return false
          }
          return true
        }
        case 'reduce': {
          let idx = 0
          let acc = args.length >= 2 ? args[1] : undefined
          if (args.length < 2) {
            while (idx < obj.length && !(idx in obj)) idx++
            if (idx >= obj.length) throw new TypeError('Reduce of empty array with no initial value')
            acc = obj[idx++]
          }
          for (; idx < obj.length; idx++) {
            if (idx in obj) acc = await cb[INTERPRETED_FN].invoke(undefined, [acc, obj[idx], idx, obj])
          }
          return acc
        }
        case 'sort': {
          const sorted = await asyncMergeSort(obj, cb)
          obj.splice(0, obj.length, ...sorted)
          return obj
        }
      }
    }

    if (typeof obj === 'string' && (prop === 'replace' || prop === 'replaceAll') && isInterpretedCallable(args[1])) {
      return asyncStringReplace(obj, args[0], args[1], prop === 'replaceAll')
    }

    const fn = safeGet(obj, prop)
    return callFunction(fn, obj, args)
  }

  async function evalExpr(node: AnyNode, env: Env, thisVal: unknown): Promise<unknown> {
    tick()
    switch (node.type) {
      case 'Literal': {
        if (node.regex) {
          const rx = node.regex as { pattern: string; flags: string }
          return new RegExp(rx.pattern, rx.flags)
        }
        return node.value
      }

      case 'Identifier':
        return readIdentifier(node.name as string, env)

      case 'ThisExpression':
        return thisVal

      case 'TemplateLiteral': {
        const quasis = node.quasis as AnyNode[]
        const exprs = node.expressions as AnyNode[]
        let out = ''
        for (let i = 0; i < quasis.length; i++) {
          out += ((quasis[i].value as { cooked?: string; raw: string }).cooked ?? (quasis[i].value as { raw: string }).raw)
          if (i < exprs.length) {
            out += String(await evalExpr(exprs[i], env, thisVal))
          }
        }
        return out
      }

      case 'ArrayExpression': {
        const out: unknown[] = []
        for (const el of node.elements as Array<AnyNode | null>) {
          if (!el) {
            out.length += 1
          } else if (el.type === 'SpreadElement') {
            const iterable = await evalExpr(el.argument as AnyNode, env, thisVal)
            if (iterable && typeof (iterable as Iterable<unknown>)[Symbol.iterator] === 'function') {
              for (const item of iterable as Iterable<unknown>) out.push(item)
            }
          } else {
            out.push(await evalExpr(el, env, thisVal))
          }
        }
        return out
      }

      case 'ObjectExpression': {
        const obj: Record<PropertyKey, unknown> = {}
        for (const prop of node.properties as AnyNode[]) {
          if (prop.type === 'SpreadElement') {
            const src = await evalExpr(prop.argument as AnyNode, env, thisVal)
            if (src && typeof src === 'object') {
              for (const k of Object.keys(src as Record<string, unknown>)) {
                if (!BLOCKED_PROPS.has(k)) obj[k] = safeGet(src, k)
              }
            }
            continue
          }
          const key = prop.computed
            ? ((await evalExpr(prop.key as AnyNode, env, thisVal)) as PropertyKey)
            : (prop.key as AnyNode).type === 'Identifier'
              ? ((prop.key as AnyNode).name as string)
              : ((prop.key as AnyNode).value as PropertyKey)
          if (typeof key === 'string' && BLOCKED_PROPS.has(key)) continue
          obj[key] = await evalExpr(prop.value as AnyNode, env, thisVal)
        }
        return obj
      }

      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return createClosure(node, env, thisVal)

      case 'ChainExpression':
        return evalExpr(node.expression as AnyNode, env, thisVal)

      case 'MemberExpression': {
        const { obj, prop, shortCircuit } = await resolveMember(node, env, thisVal)
        if (shortCircuit) return undefined
        return safeGet(obj, prop)
      }

      case 'CallExpression': {
        const callee = node.callee as AnyNode
        if (callee.type === 'MemberExpression') {
          const { obj, prop, shortCircuit } = await resolveMember(callee, env, thisVal)
          if (shortCircuit) return undefined
          if (node.optional && (obj === null || obj === undefined)) return undefined
          const fnCheck = safeGet(obj, prop)
          if (node.optional && (fnCheck === null || fnCheck === undefined)) return undefined
          const args = await evalArgs(node.arguments as AnyNode[], env, thisVal)
          return evalMethodCall(obj, prop, args)
        }
        const fn = await evalExpr(callee, env, thisVal)
        if (node.optional && (fn === null || fn === undefined)) return undefined
        const args = await evalArgs(node.arguments as AnyNode[], env, thisVal)
        return callFunction(fn, topThis, args)
      }

      case 'NewExpression': {
        const ctor = await evalExpr(node.callee as AnyNode, env, thisVal)
        if (typeof ctor !== 'function' || ctor === Function || ctor === (async function () {}).constructor) {
          throw new TypeError('Constructor is not allowed or not a function')
        }
        const args = await evalArgs(node.arguments as AnyNode[], env, thisVal)
        if (isInterpretedCallable(ctor)) {
          const instance: Record<string, unknown> = {}
          const ret = await ctor[INTERPRETED_FN].invoke(instance, args)
          return ret && (typeof ret === 'object' || typeof ret === 'function') ? ret : instance
        }
        return Reflect.construct(ctor, args)
      }

      case 'AwaitExpression': {
        const v = await evalExpr(node.argument as AnyNode, env, thisVal)
        return isThenable(v) ? await v : v
      }

      case 'UnaryExpression': {
        const op = node.operator as string
        const arg = node.argument as AnyNode
        if (op === 'typeof') {
          if (arg.type === 'Identifier') {
            const found = lookupEnv(env, arg.name as string)
            return found ? typeof found.vars[arg.name as string] : 'undefined'
          }
          return typeof (await evalExpr(arg, env, thisVal))
        }
        if (op === 'delete') {
          if (arg.type === 'MemberExpression') {
            const { obj, prop, shortCircuit } = await resolveMember(arg, env, thisVal)
            if (shortCircuit || obj === null || obj === undefined) return true
            if (FROZEN_BUILTIN_PROTOS.has(obj)) return false
            return delete (obj as Record<PropertyKey, unknown>)[prop]
          }
          return true
        }
        const val = await evalExpr(arg, env, thisVal)
        switch (op) {
          case '!': return !val
          case '+': return +(val as number)
          case '-': return -(val as number)
          case '~': return ~(val as number)
          case 'void': return undefined
          default: return undefined
        }
      }

      case 'UpdateExpression': {
        const op = node.operator as '++' | '--'
        const prefix = Boolean(node.prefix)
        const delta = op === '++' ? 1 : -1
        const arg = node.argument as AnyNode
        if (arg.type === 'Identifier') {
          const name = arg.name as string
          const prev = Number(readIdentifier(name, env))
          const next = prev + delta
          writeIdentifier(name, next, env)
          return prefix ? next : prev
        }
        if (arg.type === 'MemberExpression') {
          const { obj, prop } = await resolveMember(arg, env, thisVal)
          const prev = Number(safeGet(obj, prop))
          const next = prev + delta
          safeSet(obj, prop, next)
          return prefix ? next : prev
        }
        throw new SyntaxError('Invalid update target')
      }

      case 'BinaryExpression': {
        const left = await evalExpr(node.left as AnyNode, env, thisVal)
        const right = await evalExpr(node.right as AnyNode, env, thisVal)
        switch (node.operator) {
          case '+': return (left as number) + (right as number)
          case '-': return (left as number) - (right as number)
          case '*': return (left as number) * (right as number)
          case '/': return (left as number) / (right as number)
          case '%': return (left as number) % (right as number)
          case '**': return (left as number) ** (right as number)
          case '==': return left == right
          case '!=': return left != right
          case '===': return left === right
          case '!==': return left !== right
          case '<': return (left as number) < (right as number)
          case '<=': return (left as number) <= (right as number)
          case '>': return (left as number) > (right as number)
          case '>=': return (left as number) >= (right as number)
          case '&': return (left as number) & (right as number)
          case '|': return (left as number) | (right as number)
          case '^': return (left as number) ^ (right as number)
          case '<<': return (left as number) << (right as number)
          case '>>': return (left as number) >> (right as number)
          case '>>>': return (left as number) >>> (right as number)
          case 'in': return (left as PropertyKey) in (right as object)
          case 'instanceof': return typeof right === 'function' ? left instanceof right : false
          default: return undefined
        }
      }

      case 'LogicalExpression': {
        const left = await evalExpr(node.left as AnyNode, env, thisVal)
        switch (node.operator) {
          case '&&': return left ? evalExpr(node.right as AnyNode, env, thisVal) : left
          case '||': return left ? left : evalExpr(node.right as AnyNode, env, thisVal)
          case '??': return left !== null && left !== undefined ? left : evalExpr(node.right as AnyNode, env, thisVal)
          default: return left
        }
      }

      case 'ConditionalExpression':
        return (await evalExpr(node.test as AnyNode, env, thisVal))
          ? evalExpr(node.consequent as AnyNode, env, thisVal)
          : evalExpr(node.alternate as AnyNode, env, thisVal)

      case 'SequenceExpression': {
        let out: unknown
        for (const expr of node.expressions as AnyNode[]) {
          out = await evalExpr(expr, env, thisVal)
        }
        return out
      }

      case 'AssignmentExpression': {
        const op = node.operator as string
        const left = node.left as AnyNode
        if (op === '=') {
          const val = await evalExpr(node.right as AnyNode, env, thisVal)
          await bindPattern(left, val, env, thisVal)
          return val
        }
        const readTarget = async (): Promise<{ get: () => unknown; set: (v: unknown) => unknown }> => {
          if (left.type === 'Identifier') {
            const name = left.name as string
            return {
              get: () => readIdentifier(name, env),
              set: (v) => writeIdentifier(name, v, env),
            }
          }
          if (left.type === 'MemberExpression') {
            const { obj, prop } = await resolveMember(left, env, thisVal)
            return {
              get: () => safeGet(obj, prop),
              set: (v) => safeSet(obj, prop, v),
            }
          }
          throw new SyntaxError('Invalid assignment target')
        }
        const target = await readTarget()
        const cur = target.get()
        if (op === '&&=') return cur ? target.set(await evalExpr(node.right as AnyNode, env, thisVal)) : cur
        if (op === '||=') return cur ? cur : target.set(await evalExpr(node.right as AnyNode, env, thisVal))
        if (op === '??=') return cur !== null && cur !== undefined ? cur : target.set(await evalExpr(node.right as AnyNode, env, thisVal))
        const rhs = await evalExpr(node.right as AnyNode, env, thisVal)
        let next: unknown
        switch (op) {
          case '+=': next = (cur as number) + (rhs as number); break
          case '-=': next = (cur as number) - (rhs as number); break
          case '*=': next = (cur as number) * (rhs as number); break
          case '/=': next = (cur as number) / (rhs as number); break
          case '%=': next = (cur as number) % (rhs as number); break
          case '**=': next = (cur as number) ** (rhs as number); break
          case '&=': next = (cur as number) & (rhs as number); break
          case '|=': next = (cur as number) | (rhs as number); break
          case '^=': next = (cur as number) ^ (rhs as number); break
          case '<<=': next = (cur as number) << (rhs as number); break
          case '>>=': next = (cur as number) >> (rhs as number); break
          case '>>>=': next = (cur as number) >>> (rhs as number); break
          default: next = rhs
        }
        return target.set(next)
      }

      default:
        return undefined
    }
  }

  const body = ast.body as AnyNode[]
  hoistDeclarations(body, rootEnv, topThis)
  const result = await evalStatements(body, rootEnv, topThis, true)
  if (isSignal(result) && result.kind === 'return') return result.value
  return result
}
