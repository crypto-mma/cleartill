# Terms of Service (ClearTill v1.0.0)

Effective Date: 2026-12-13

## 1. Scope of Software
ClearTill is an independent, non-custodial **Goods & Services Merchant / Freelancer POS (Pi-Only Commerce)** software utility designed to help merchants and freelancers verify incoming Pi Mainnet transactions, prevent fake payment screenshot fraud, issue offline self-verifying SHA-256 receipts, and generate daily closing Z-reports.

## 2. Independent Project Notice
ClearTill is an independent open-source software project and is not affiliated with, endorsed by, or operated by Pi Network, SocialChain, or the Pi Core Team.

## 3. Non-Custodial & Pi-Only Commerce Only
- ClearTill does not hold, custody, transmit, escrow, or convert user funds.
- ClearTill does not support off-chain fiat/cryptocurrency exchange, brokerage, or third-party escrow services.
- Operators are solely responsible for ensuring that their merchant receiving address (`G...`) is accurate and that their local goods and services commerce complies with applicable local laws, tax reporting obligations, and Pi Mainnet policies.

## 4. Direct Pi Wallet Payment Requirement
Customers must pay directly from Pi Wallet rather than centralized exchange withdrawals, because withdrawal fees alter the exact stroop amount required for deterministic matching.

## 5. Operational Limitations & No Warranty
- On-chain verification depends on the availability of the configured Pi Mainnet Horizon API. When Horizon is unreachable or rate-limited, ClearTill enters `HORIZON_DEGRADED` status and never fabricates payment approval.
- Under SoloHost Remote v0.6.4, remote access supports single-device pairing; ClearTill is intended as a single-counter / solo-operator register.
- This software is provided "AS IS", without warranty of any kind, express or implied. In no event shall the authors be liable for any claim, damages, or commercial loss arising from the use of this software.
