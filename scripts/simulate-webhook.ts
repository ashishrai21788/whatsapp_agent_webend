// Test script: Simulates a WhatsApp webhook POST to the local server

import axios from 'axios';
import crypto from 'crypto';

// Load env manually for test scripts
import dotenv from 'dotenv';
dotenv.config();

const PORT = process.env.PORT || '3000';
const APP_SECRET = process.env.WHATSAPP_APP_SECRET || '';
const PHONE = (process.env.ALLOWED_PHONE_NUMBERS || '').split(',')[0]?.trim();

async function main(): Promise<void> {
  console.log('=== Simulate WhatsApp Webhook ===\n');

  if (!APP_SECRET) {
    throw new Error('Missing WHATSAPP_APP_SECRET in .env');
  }
  if (!PHONE) {
    throw new Error('Missing ALLOWED_PHONE_NUMBERS in .env');
  }

  const issueText = process.argv[2] || 'The login button is broken on mobile. It does not respond to taps.';

  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WHATSAPP_BUSINESS_ACCOUNT_ID',
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15551234567', phone_number_id: 'PHONE_NUMBER_ID' },
              contacts: [{ profile: { name: 'Test User' }, wa_id: PHONE }],
              messages: [
                {
                  from: PHONE,
                  id: `wamid.test_${Date.now()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  text: { body: issueText },
                  type: 'text',
                },
              ],
            },
            field: 'messages',
          },
        ],
      },
    ],
  };

  const body = JSON.stringify(payload);
  const signature = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex');

  console.log(`Sending webhook to http://localhost:${PORT}/webhook`);
  console.log(`Phone: ${PHONE}`);
  console.log(`Issue: ${issueText.slice(0, 100)}`);
  console.log(`Signature: ${signature.slice(0, 30)}...\n`);

  try {
    const response = await axios.post(`http://localhost:${PORT}/webhook`, payload, {
      timeout: 5000,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature,
      },
    });

    console.log(`Response: ${response.status}`);

    if (response.status === 200) {
      console.log('\nWebhook accepted! Check server and worker logs for processing.');
    }
  } catch (err: any) {
    if (err.response) {
      console.error(`Server returned: ${err.response.status}`);
      console.error('Body:', JSON.stringify(err.response.data));
    } else {
      console.error(`Failed to connect: ${err.message}`);
      console.error('Is the server running? Start with: npm run dev');
    }
    process.exit(1);
  }

  console.log('\n=== Simulation complete ===');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\nSimulation failed: ${err.message}`);
    process.exit(1);
  });
