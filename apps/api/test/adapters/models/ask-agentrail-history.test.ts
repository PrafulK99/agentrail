import { describe, expect, it } from 'vitest';

import { anthropicMessagesOf } from '../../../src/adapters/anthropic/ask-agentrail-adapter.js';
import { summaryAsText } from '../../../src/adapters/models/ask-agentrail-blocks.js';
import { responsesInputOf } from '../../../src/adapters/models/ask-agentrail-responses.js';
import type { ConversationMessage } from '../../../src/ports/ask-agentrail-model.js';

const TERRA = { provider: 'azure', model: 'gpt-6.1-terra' } as const;

const call = {
  type: 'tool_use',
  id: 'toolu_list_tags',
  name: 'run_operation',
  input: { name: 'tags_list', input: {} },
};

/** A conversation Claude wrote before the chat moved: compacted, with thinking. */
const claudeConversation: ConversationMessage[] = [
  {
    role: 'user',
    content: [
      { type: 'compaction', content: 'Priya has 5 tags.' },
      { type: 'text', text: 'Which tag has most prompts?' },
    ],
  },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'List them.', signature: 'sig-claude' },
      { type: 'text', text: 'Let me check.' },
      call,
    ],
  },
  {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'toolu_list_tags',
        content: 'Not run: this answer could not finish.',
        is_error: true,
      },
    ],
  },
];

describe("Ask Agentrail's history as the Responses API reads it", () => {
  // Fails if someone sends Claude's thinking to Azure, which refuses it, loses
  // the summary of a conversation Claude compacted, or answers a call by
  // anything but its id.
  it('reads a conversation Claude wrote: its summary, text and calls, without its thinking', () => {
    expect(responsesInputOf(claudeConversation, TERRA)).toEqual([
      { role: 'user', content: summaryAsText('Priya has 5 tags.') },
      { role: 'user', content: 'Which tag has most prompts?' },
      { role: 'assistant', content: 'Let me check.' },
      {
        type: 'function_call',
        call_id: 'toolu_list_tags',
        name: 'run_operation',
        arguments: '{"name":"tags_list","input":{}}',
      },
      {
        type: 'function_call_output',
        call_id: 'toolu_list_tags',
        output: 'Error: Not run: this answer could not finish.',
      },
    ]);
  });

  // Fails if someone sends one model's encrypted reasoning to another, which
  // cannot read it and refuses the call, or drops a model's own reasoning.
  it('sends reasoning back only to the model that wrote it', () => {
    const reasoning = (model: string) => ({
      type: 'reasoning',
      provider: 'azure',
      model,
      item: { id: `rs_${model}`, type: 'reasoning', encrypted_content: 'x' },
    });
    const conversation: ConversationMessage[] = [
      {
        role: 'assistant',
        content: [reasoning('gpt-6.1-terra'), reasoning('gpt-6-luna')],
      },
    ];

    expect(responsesInputOf(conversation, TERRA)).toEqual([
      { id: 'rs_gpt-6.1-terra', type: 'reasoning', encrypted_content: 'x' },
    ]);
  });
});

describe("Ask Agentrail's history as Anthropic reads it, after the chat moved", () => {
  // Fails if someone sends Azure's reasoning to Claude, or Azure's summary as
  // a block Claude does not know: going back to Claude would fail every
  // conversation Azure touched.
  it('leaves out Azure’s reasoning and reads its summary as text', () => {
    const conversation: ConversationMessage[] = [
      {
        role: 'user',
        content: [
          {
            type: 'summary',
            text: 'Priya has 5 tags.',
            provider: 'azure',
            model: 'gpt-6.1-terra',
          },
          { type: 'text', text: 'Which tag has most prompts?' },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'reasoning',
            provider: 'azure',
            model: 'gpt-6.1-terra',
            item: { id: 'rs_1', type: 'reasoning' },
          },
          { type: 'text', text: 'stage_installation has 12.' },
        ],
      },
    ];

    expect(anthropicMessagesOf(conversation)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: summaryAsText('Priya has 5 tags.') },
          { type: 'text', text: 'Which tag has most prompts?' },
        ],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'stage_installation has 12.' }],
      },
    ]);
  });
});
