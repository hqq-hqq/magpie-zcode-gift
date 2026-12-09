// Throwaway: verify attestation works on a headless Linux host via Xvfb.
import { captchaConfig, attestation } from "../lib/captcha.mjs"
const cfg = await captchaConfig()
console.log("CFG " + JSON.stringify(cfg))
const t = Date.now()
const att = await attestation(cfg)
console.log("ATT_OK ms=" + (Date.now() - t) + " preview=" + JSON.stringify(att).slice(0, 200))
