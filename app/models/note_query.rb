# Answers a question from the workspace's pages with the model the workspace
# chose in Settings > Ask. Optional and off by default; nothing else in the
# app calls a model. Page selection is a plain full-text search.
class NoteQuery
  NOTE_LIMIT = 8
  NOTE_CHARS = 6_000
  MAX_TOKENS = 8_192
  SYSTEM = <<~TEXT.freeze
    You answer questions about a person's own notes. Use only the notes given.
    Name the notes you drew on with their titles in square brackets, like [Reading list].
    If the notes do not cover the question, say so in one sentence.
    Keep answers short and plain.
  TEXT

  Answer = Struct.new(:text, :pages, :error, keyword_init: true)

  def initialize(account)
    @account = account
  end

  def ask(question)
    question = question.to_s.strip
    return Answer.new(error: "Ask something first.") if question.blank?
    return Answer.new(error: "Add a model key in Settings > Ask first.") unless @account.ai_ready?

    pages = pick(question)
    return Answer.new(pages: [], error: "No pages yet. Write some notes, then ask again.") if pages.empty?

    client = Anthropic::Client.new(api_key: @account.ai_api_key)
    message = client.messages.create(model: @account.ai_model, max_tokens: MAX_TOKENS, system_: SYSTEM,
      messages: [ { role: "user", content: prompt(question, pages) } ])
    if message.stop_reason == :refusal
      Answer.new(pages: pages, error: "The model declined to answer that.")
    else
      Answer.new(text: message.content.filter_map { |block| block.text if block.type == :text }.join("\n"), pages: pages)
    end
  rescue Anthropic::Errors::APIStatusError => e
    Answer.new(pages: pages, error: e.status == 401 ? "The model key was rejected. Check it in Settings > Ask." : "The model returned an error (#{e.status}).")
  rescue Anthropic::Errors::APIConnectionError
    Answer.new(pages: pages, error: "Could not reach the model. Try again in a moment.")
  end

  def pick(question)
    found = @account.pages.active.notes.relevant_to(question).limit(NOTE_LIMIT).to_a
    found.presence || @account.pages.active.notes.recent.limit(NOTE_LIMIT).to_a
  end

  private

  def prompt(question, pages)
    notes = pages.map { |p| "<note title=\"#{p.display_title.gsub('"', "'")}\">\n#{p.body.first(NOTE_CHARS)}\n</note>" }
    "#{notes.join("\n\n")}\n\nQuestion: #{question}"
  end
end
