import OpenAI from 'openai';
import { getSettings } from '../shared/settings';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface ChatOptions {
  messages: ChatMessage[];
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onToolCall?: (call: {
    id: string;
    name: string;
    arguments: string;
  }) => void;
}

export interface ChatResult {
  content: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  finishReason: string | null;
}

async function makeClient(): Promise<OpenAI> {
  const settings = await getSettings();
  return new OpenAI({
    apiKey: settings.apiKey || 'sk-missing',
    baseURL: settings.baseUrl,
    dangerouslyAllowBrowser: true,
  });
}

export async function chat(opts: ChatOptions): Promise<ChatResult> {
  const settings = await getSettings();
  const client = await makeClient();

  const stream = await client.chat.completions.create(
    {
      model: settings.model,
      messages: opts.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
      tools: opts.tools,
      temperature: settings.temperature,
      max_tokens: settings.maxTokens,
      stream: true,
    },
    { signal: opts.signal },
  );

  let content = '';
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  const partials = new Map<number, { id: string; name: string; arguments: string }>();
  let finishReason: string | null = null;

  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (delta?.content) {
      content += delta.content;
      opts.onDelta?.(delta.content);
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let acc = partials.get(idx);
        if (!acc) {
          acc = { id: tc.id ?? '', name: '', arguments: '' };
          partials.set(idx, acc);
        }
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name += tc.function.name;
        if (tc.function?.arguments) acc.arguments += tc.function.arguments;
      }
    }
  }

  for (const [, acc] of partials) {
    toolCalls.push(acc);
    opts.onToolCall?.(acc);
  }

  return { content, toolCalls, finishReason };
}