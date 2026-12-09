import { useState } from 'react';
import {
  createAIProvider,
  deleteAIProvider,
  setActiveProvider,
  updateAIProvider,
  type AIProviderInput,
} from '../db/repo';
import { LLM_PROTOCOL_LABEL, type AIProvider, type LLMProtocol } from '../db/types';
import { AppIcon } from '../components/icons';
import { ChipGroup, ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import { useAIProviders } from '../hooks/useData';
import { useNav } from '../nav';
import {
  PROVIDER_PRESETS,
  fullUrl,
  normalizeBaseUrl,
  testConnection,
  type LLMConfig,
  type ProviderPreset,
} from '../lib/llm';
import { isNative } from '../lib/platform';

const PROTOCOLS: LLMProtocol[] = ['openai', 'anthropic'];

/**
 * 私有网段的地址。判断依据对应 Info.plist 里 NSAllowsLocalNetworking 覆盖的范围：
 * 私有网段、localhost、`.local`，以及不含点的裸主机名（那类名字只可能在本地解析）。
 *
 * 裸名字那一支不是凑数，但它的来路和我一开始写的注释不一样（实测过）：
 * normalizeBaseUrl 的「补协议头」白名单只认 localhost / 127. / 0.0.0.0 / 私有网段，
 * 所以 `ollama:11434/v1`、`nas:8080/v1` 这类内网名会被补成 **https**，不是 http ——
 * 也就是说这一支只对「用户自己写了 `http://ollama:11434/v1`」才生效。
 * 那种写法恰恰是 ATS 的 NSAllowsLocalNetworking 明确放行的一类（不含点的非限定
 * 主机名），所以不能对它报警。
 */
const LAN_ADDRESS =
  /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.local$)/;

function isLanAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    // 解析不出主机名（用户写了一半），不当作局域网 —— 宁可多提醒一句
    return false;
  }
  return LAN_ADDRESS.test(host) || !host.includes('.');
}

interface Draft {
  label: string;
  protocol: LLMProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 输入框里是字符串。空串 = 不填，落到库里是 0（OpenAI 协议下表示不发这个字段） */
  maxTokens: string;
  /** 这个模型能不能收图片。默认关：给纯文本模型发图片块会直接 400 */
  supportsVision: boolean;
}

function draftOf(p?: AIProvider): Draft {
  return {
    label: p?.label ?? '',
    protocol: p?.protocol ?? 'openai',
    baseUrl: p?.baseUrl ?? '',
    apiKey: p?.apiKey ?? '',
    model: p?.model ?? '',
    maxTokens: p && p.maxTokens > 0 ? String(p.maxTokens) : '',
    supportsVision: p?.supportsVision === true,
  };
}

function cfgOf(d: Draft): LLMConfig {
  const n = Number(d.maxTokens.trim());
  return {
    protocol: d.protocol,
    baseUrl: d.baseUrl,
    apiKey: d.apiKey,
    model: d.model,
    maxTokens: Number.isFinite(n) && n > 0 ? Math.round(n) : 0,
  };
}

/** 本机地址不校验 Key：Ollama 和 LM Studio 都不看这个头 */
function isLocal(url: string): boolean {
  return /(localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
    url,
  );
}

export function AIProvidersScreen() {
  const nav = useNav();
  const providers = useAIProviders();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AIProvider | null>(null);
  const [deleting, setDeleting] = useState<AIProvider | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const list = providers ?? [];

  return (
    <>
      <Header
        title="模型配置"
        onBack={nav.back}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => setCreating(true)}
          >
            新建
          </button>
        }
      />

      <div className="screen">
        {/* 这一屏的信任基础，放在最上面而不是藏在表单里：用户第一次进来
            最想知道的就是「我的 Key 会去哪儿」 */}
        <div className="banner banner--accent">
          <span>🔒</span>
          <div className="banner__body">
            Key 只存在这台设备上，不会同步、也不会写进备份文件。聊天时，你选择发送的那些数据会直接发给这里填的服务商。
          </div>
        </div>

        {err && (
          <div className="banner banner--warn">
            <AppIcon name="warning" size={22} />
            <div className="banner__body">{err}</div>
          </div>
        )}

        {providers !== undefined && list.length === 0 && (
          <Empty
            icon="plug"
            title="还没有配置模型"
            body="至少要有一份可用的配置，助手才能开始聊天。填地址、Key 和模型名三样就行，也可以从常见服务商里选一个预设。"
            action={
              <button className="btn btn--primary" onClick={() => setCreating(true)}>
                新建配置
              </button>
            }
          />
        )}

        {list.length > 0 && (
          <div className="card card--flush">
            {list.map((p) => (
              <div className="row" key={p.id}>
                {/* 点整行 = 编辑；尾部的按钮 = 启用。两个点击目标职责分开，
                    和指标库那行同一个道理：挨着放又合成一个必然误触 */}
                <button
                  className="row__main"
                  style={{ textAlign: 'left' }}
                  aria-label={`编辑 ${p.label}`}
                  onClick={() => setEditing(p)}
                >
                  <div className="row__title">
                    {p.label}
                    {p.isActive && (
                      <span className="badge badge--accent" style={{ marginLeft: 6 }}>
                        启用中
                      </span>
                    )}
                  </div>
                  <div className="row__sub">
                    {LLM_PROTOCOL_LABEL[p.protocol]} · {p.model || '未填模型'} · {p.baseUrl}
                  </div>
                </button>
                {!p.isActive && (
                  <button
                    className="btn btn--ghost"
                    style={{ minHeight: 36, flexShrink: 0 }}
                    onClick={() => void setActiveProvider(p.id)}
                  >
                    启用
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
          可以存多份配置（比如一份线上的、一份本机 Ollama 的），随时切换。聊天用的是标着「启用中」的那一份，
          历史会话不会因为换了配置而丢。
        </div>
      </div>

      {creating && (
        <ProviderSheet
          onClose={() => setCreating(false)}
          onSaved={() => setCreating(false)}
        />
      )}
      {editing && (
        <ProviderSheet
          existing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}

      {deleting && (
        <ConfirmSheet
          title="删除配置"
          message={`「${deleting.label}」将从这台设备上删除，聊天记录不受影响。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteAIProvider(deleting.id).then((res) => {
              if (!res.ok) setErr(res.reason ?? '删除失败');
            });
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────
// 新建 / 编辑一份配置
// ─────────────────────────────────────────────────────────

/**
 * 表单定义在模块作用域，**不在组件内部** —— 放进组件里每次渲染都会重新
 * 创建组件类型，React 会把整张表单卸载重建，输入的焦点和内容都会丢。
 * （ui.tsx 的 ChipGroup 上面记着同一条教训）
 */
function ProviderSheet({
  existing,
  onClose,
  onSaved,
}: {
  existing?: AIProvider;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(existing));
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // 改任何一栏，上一次的连接测试结论就作废了 —— 留着它比没有更误导
  const patch = (p: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setResult(null);
    setErr(null);
  };

  const applyPreset = (p: ProviderPreset) => {
    setDraft((d) => ({
      ...d,
      protocol: p.protocol,
      baseUrl: p.baseUrl || d.baseUrl,
      // 模型名以服务商文档为准；预设只给一个大概率还能用的默认值
      model: d.model.trim() === '' ? (p.modelHint ?? '') : d.model,
      // 名称是自己起的就不动；还挂着上一个预设的名字就跟着换
      label:
        (d.label.trim() === '' || PROVIDER_PRESETS.some((q) => q.label === d.label.trim())) &&
        p.baseUrl
          ? p.label
          : d.label,
    }));
    setResult(null);
    setErr(null);
  };

  const save = () => {
    const input: AIProviderInput = {
      label: draft.label,
      protocol: draft.protocol,
      baseUrl: draft.baseUrl,
      apiKey: draft.apiKey,
      model: draft.model,
      maxTokens: cfgOf(draft).maxTokens,
      supportsVision: draft.supportsVision,
    };
    // 就地校验。这三样错了都会变成一句看不懂的 404 / 401，
    // 在点保存这一刻拦住，比让用户去猜要好
    if (normalizeBaseUrl(input.baseUrl) === '') {
      setErr('地址不能为空');
      return;
    }
    if (input.model.trim() === '') {
      setErr('模型名不能为空。各家模型名不同，以服务商文档为准');
      return;
    }
    if (!isLocal(input.baseUrl) && input.apiKey.trim() === '') {
      setErr('API Key 不能为空（本机地址除外）');
      return;
    }
    void (async () => {
      if (existing) await updateAIProvider(existing.id, input);
      else await createAIProvider(input);
      onSaved();
    })();
  };

  const runTest = () => {
    setTesting(true);
    setResult(null);
    void testConnection(cfgOf(draft)).then((res) => {
      setResult(res);
      setTesting(false);
    });
  };

  const url = fullUrl(cfgOf(draft));
  const httpUrl = /^http:\/\//i.test(url);
  // 判据要分平台，因为拦人的是两套完全不同的东西：
  //
  // 网页版拦的是「混合内容」—— https 页面请求 http 地址会被浏览器直接掐掉，
  // 报错只有干巴巴一句「请求发不出去」。PWA 是 https、局域网里的 Ollama 是
  // http，必撞。
  //
  // 原生版拦人的是 ATS。capacitor://localhost 既不是 https 也不是 http，
  // 所以照抄 location.protocol 的判据在原生下恒为 false（原先就是这个毛病，
  // 只是恰好没暴露）。原生下改成看地址本身，并且只对 ATS 例外覆盖不到的地址
  // 告警 —— 局域网地址已经由 Info.plist 的 NSAllowsLocalNetworking 放行了，
  // 对它们告警等于凭空吓人。
  const blockedUrl = isNative()
    ? httpUrl && !isLanAddress(url)
    : window.location.protocol === 'https:' && httpUrl;
  const canTest = draft.baseUrl.trim() !== '' && draft.model.trim() !== '';

  return (
    <>
      <Sheet
        title={existing ? '编辑配置' : '新建配置'}
        onClose={onClose}
        footer={
          <div className="btn-row">
            <button
              className="btn btn--block"
              disabled={!canTest || testing}
              onClick={runTest}
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button className="btn btn--primary btn--block" onClick={save}>
              {existing ? '保存' : '添加'}
            </button>
          </div>
        }
      >
        {result && (
          <div className={`banner ${result.ok ? 'banner--accent' : 'banner--warn'}`}>
            <AppIcon name={result.ok ? 'check' : 'warning'} size={22} />
            <div className="banner__body">{result.detail}</div>
          </div>
        )}
        {err && (
          <div className="banner banner--warn">
            <AppIcon name="warning" size={22} />
            <div className="banner__body">{err}</div>
          </div>
        )}

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>服务商</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PROVIDER_PRESETS.map((p) => (
              <button
                key={p.label}
                className="btn"
                style={{
                  minHeight: 40,
                  fontSize: 14.5,
                  padding: '0 12px',
                  background: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                }}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            选一个只是帮你填好下面几栏，填完照样能改。
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>名称</div>
          <input
            className="input"
            value={draft.label}
            aria-label="名称"
            onChange={(e) => patch({ label: e.target.value })}
            placeholder="例如：DeepSeek"
          />
        </div>

        <ChipGroup
          label="协议"
          options={PROTOCOLS}
          value={draft.protocol}
          onChange={(v) => patch({ protocol: v })}
          labels={LLM_PROTOCOL_LABEL}
          hint="绝大多数服务商都提供「OpenAI 兼容」端点；只有 Anthropic 官方要选原生协议。不确定就选 OpenAI 兼容。"
        />

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>接口地址</div>
          <input
            className="input"
            value={draft.baseUrl}
            aria-label="接口地址"
            onChange={(e) => patch({ baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          {draft.baseUrl.trim() !== '' && (
            <div
              style={{
                marginTop: 6,
                fontSize: 12.5,
                color: 'var(--text-faint)',
                lineHeight: 1.6,
                wordBreak: 'break-all',
              }}
            >
              完整地址：{url}
              <br />
              粘贴整条 URL 也行，会自动截到 /v1 那一层。地址漏了 /v1 是最常见的 404 原因。
            </div>
          )}
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>模型名</div>
          <input
            className="input"
            value={draft.model}
            aria-label="模型"
            onChange={(e) => patch({ model: e.target.value })}
            placeholder={PROVIDER_PRESETS.find((p) => p.baseUrl === normalizeBaseUrl(draft.baseUrl))?.modelHint ?? 'deepseek-chat'}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-faint)' }}>
            以服务商文档为准 —— 模型名更新很快，填错了会报 404。
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>图片</div>
          <button
            className="btn"
            aria-pressed={draft.supportsVision}
            aria-label="这个模型能看图"
            style={{
              width: '100%',
              justifyContent: 'space-between',
              borderColor: draft.supportsVision ? 'var(--accent)' : 'var(--border)',
            }}
            onClick={() => patch({ supportsVision: !draft.supportsVision })}
          >
            <span>{draft.supportsVision ? '这个模型能看图' : '这个模型只能看文字'}</span>
            <span style={{ color: draft.supportsVision ? 'var(--accent)' : 'var(--text-faint)' }}>
              {draft.supportsVision ? '✓' : '关'}
            </span>
          </button>
          <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            打开后聊天页才会出现图片按钮。只有多模态模型（GPT-4o、Claude、Gemini、Qwen-VL
            这类）能收图片；纯文本模型收到图片会直接报错，不确定就先关着。
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>API Key</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              className="input"
              type={showKey ? 'text' : 'password'}
              value={draft.apiKey}
              aria-label="API Key"
              onChange={(e) => patch({ apiKey: e.target.value })}
              placeholder={isLocal(draft.baseUrl) ? '本机服务可以留空' : 'sk-…'}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <button
              className="btn btn--ghost"
              style={{ minHeight: 44, flexShrink: 0 }}
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              onClick={() => setShowKey((v) => !v)}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
            最大回复长度
          </div>
          <input
            className="input"
            inputMode="numeric"
            value={draft.maxTokens}
            aria-label="最大回复长度"
            onChange={(e) => patch({ maxTokens: e.target.value })}
            placeholder="2048"
          />
          <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            Anthropic 协议必填，留空按 2048 算。OpenAI 兼容协议留空就是干脆不发这个字段，
            可以绕开「推理模型只认 max_completion_tokens」那类兼容问题。
          </div>
        </div>

        {blockedUrl && (
          <div className="banner banner--warn">
            <AppIcon name="warning" size={22} />
            <div className="banner__body">
              {isNative()
                ? 'iOS 默认不允许发出明文 http 请求。局域网内的地址已经放行，公网的 http 地址连不上 —— 请改用 https。'
                : '当前页面是 https，浏览器会拦掉发往 http 地址的请求。本机的 Ollama / LM Studio 请改用 https 地址，或换一个能被 https 访问的地址。'}
            </div>
          </div>
        )}

        <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
          API Key 只保存在这台设备上，
          <span style={{ color: 'var(--text-dim)' }}>不会写进备份文件</span>
          ，换手机后需要重新填写。密钥以明文存在
          {isNative() ? 'app 的本地数据库里' : '浏览器本地数据库里'}，请不要在共用设备上填写。
        </div>

        {existing && (
          <button
            className="btn btn--block"
            style={{ marginTop: 18, color: 'var(--red)' }}
            onClick={() => setConfirmDelete(true)}
          >
            删除这份配置
          </button>
        )}
      </Sheet>

      {/* 确认框是 Sheet 的**兄弟**而不是子节点：两层 fixed + z-index 叠在
          一起会各建一个层叠上下文，子节点那层会压在背景幕布下面点不动 */}
      {confirmDelete && existing && (
        <ConfirmSheet
          title="删除配置"
          message={`「${existing.label}」将从这台设备上删除，聊天记录不受影响。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteAIProvider(existing.id).then(() => onSaved());
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
