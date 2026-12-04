const categories = [
  'Material',
  'Labor',
  'Equipment',
  'Transportation',
  'Subcontractor',
  'Utilities',
  'Other'
];

export async function extractSlipWithOpenAI(buffer, mimeType, projects = []) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const error = new Error('ยังไม่ได้ตั้งค่า OPENAI_API_KEY ในไฟล์ .env');
    error.status = 503;
    throw error;
  }

  const projectOptions = projects
    .filter(project => project && typeof project.id === 'string' && typeof project.name === 'string')
    .slice(0, 200)
    .map(project => ({ id: project.id.slice(0, 100), name: project.name.slice(0, 160) }));

  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      transaction_date: { type: 'string', description: 'วันที่ทำรายการรูปแบบ YYYY-MM-DD หรือค่าว่างถ้าอ่านไม่ได้' },
      amount: { type: 'number', description: 'จำนวนเงินที่โอนออกเป็นตัวเลขหน่วยบาท หากอ่านไม่ได้ให้เป็น 0' },
      currency: { type: 'string' },
      sender: { type: 'string' },
      recipient: { type: 'string' },
      note: { type: 'string', description: 'อ่านข้อความ Note/บันทึกช่วยจำตามที่ปรากฏบนสลิปให้ตรงที่สุด' },
      reference: { type: 'string', description: 'เลขอ้างอิงหรือเลขรายการโอน ถ้ามี' },
      category: { type: 'string', enum: categories },
      project_hint: { type: 'string', description: 'ชื่อหรือ ID โครงการจากรายการที่ให้มา หากไม่มีหลักฐานชัดเจนให้ค่าว่าง' },
      confidence: { type: 'number', description: 'ความมั่นใจโดยรวมระหว่าง 0 ถึง 1' },
      summary: { type: 'string', description: 'สรุปเหตุผลสั้น ๆ ว่าจัดหมวดหมู่จาก Note อย่างไร' }
    },
    required: [
      'transaction_date', 'amount', 'currency', 'sender', 'recipient', 'note',
      'reference', 'category', 'project_hint', 'confidence', 'summary'
    ]
  };

  const prompt = [
    'You are a careful construction-company finance assistant.',
    'Read this Thai or English bank transfer slip. Extract the transaction date, amount, sender, recipient, transfer note/memo, and reference.',
    'Classify the expense primarily from the exact Note/Memo text. Do not invent a note, project, date, amount, or recipient.',
    'Choose a project_hint only when the note or recipient clearly identifies one of the supplied projects. Otherwise return an empty string.',
    'For an outgoing payment, classify it as Material, Labor, Equipment, Transportation, Subcontractor, Utilities, or Other.',
    'If the slip does not clearly show an outgoing transfer or a value cannot be read, use amount 0 or empty text and reduce confidence.',
    'Dates must be Gregorian YYYY-MM-DD. Thai Buddhist Era dates must be converted to Gregorian.',
    'Use the amount actually transferred, not a balance or fee. Return only the required structured data.',
    `Available projects: ${JSON.stringify(projectOptions)}`
  ].join('\n');

  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: process.env.OPENAI_FINANCE_MODEL || 'gpt-4.1-mini',
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          { type: 'input_image', image_url: dataUrl, detail: 'high' }
        ]
      }],
      text: {
        format: {
          type: 'json_schema',
          name: 'slip_finance_extraction',
          strict: true,
          schema
        }
      }
    })
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    const error = new Error(
      response.status === 401
        ? 'OpenAI API Key ไม่ถูกต้อง'
        : response.status === 429
          ? 'OpenAI ใช้งานเกินโควตาหรือมีคำขอมากเกินไป กรุณาลองใหม่ภายหลัง'
          : 'AI ไม่สามารถอ่านสลิปได้ในขณะนี้ กรุณาลองใหม่'
    );
    error.status = response.status === 401 ? 503 : 502;
    error.providerStatus = response.status;
    error.providerMessage = errorBody.error?.message;
    throw error;
  }

  const result = await response.json();
  const outputText = result.output_text ||
    result.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text;
  if (!outputText) {
    const error = new Error('AI ไม่ได้ส่งผลการอ่านสลิปกลับมา');
    error.status = 502;
    throw error;
  }

  let extracted;
  try {
    extracted = JSON.parse(outputText);
  } catch {
    const error = new Error('ไม่สามารถแปลผลข้อมูลที่ AI อ่านได้');
    error.status = 502;
    throw error;
  }

  if (
    !Number.isFinite(extracted.amount) || extracted.amount < 0 ||
    !categories.includes(extracted.category) ||
    !Number.isFinite(extracted.confidence) ||
    extracted.confidence < 0 || extracted.confidence > 1
  ) {
    const error = new Error('ข้อมูลที่ AI อ่านได้ไม่ผ่านการตรวจสอบ');
    error.status = 422;
    throw error;
  }

  return extracted;
}
