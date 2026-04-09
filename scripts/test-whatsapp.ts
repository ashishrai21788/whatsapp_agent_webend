// Test script: Verifies WhatsApp API connectivity by sending a test message

import axios from 'axios';

// Load env manually for test scripts
import dotenv from 'dotenv';
dotenv.config();

const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const ALLOWED_PHONE_NUMBERS = (process.env.ALLOWED_PHONE_NUMBERS || '').split(',')[0]?.trim();

async function main(): Promise<void> {
  console.log('=== WhatsApp API Test ===\n');

  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
    throw new Error('Missing WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID in .env');
  }

  if (!ALLOWED_PHONE_NUMBERS) {
    throw new Error('Missing ALLOWED_PHONE_NUMBERS in .env');
  }

  const phone = ALLOWED_PHONE_NUMBERS;

  // Test 1: Send text message
  console.log(`1. Sending test message to ${phone}...`);
  const response = await axios.post(
    `https://graph.facebook.com/v19.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'text',
      text: { body: 'WhatsApp Agent test message. If you see this, the API is working!' },
    },
    {
      timeout: 8000,
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );

  if (response.status !== 200) {
    throw new Error(`Expected 200, got ${response.status}`);
  }

  const messageId = response.data?.messages?.[0]?.id;
  console.log(`   Message sent: ${messageId}`);
  console.log('   WhatsApp API: OK\n');

  // Test 2: Send interactive button message
  console.log('2. Sending interactive button message...');
  const buttonResponse = await axios.post(
    `https://graph.facebook.com/v19.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Test PR card — tap a button to verify interactive messages work.' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'test_accept', title: 'Test Accept' } },
            { type: 'reply', reply: { id: 'test_ignore', title: 'Test Ignore' } },
          ],
        },
      },
    },
    {
      timeout: 8000,
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );

  if (buttonResponse.status !== 200) {
    throw new Error(`Button message: expected 200, got ${buttonResponse.status}`);
  }
  console.log('   Interactive buttons: OK\n');

  console.log('=== All WhatsApp tests passed ===');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\nTest failed: ${err.message}`);
    if (axios.isAxiosError(err)) {
      console.error('Response:', JSON.stringify(err.response?.data, null, 2));
    }
    process.exit(1);
  });
