export class AiError extends Error { constructor(public code: string, message: string) { super(message); } }

export interface Llm { gen(sys: string, text: string, json?: boolean, max?: number): Promise<string> }
