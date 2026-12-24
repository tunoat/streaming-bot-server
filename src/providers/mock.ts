import type { Page } from 'playwright'
import type { Checkpoint } from '../types/index.js'
export interface Provider {
  open(): Promise<void>
  fill(email: string): Promise<void>
  proceed(): Promise<void>
  verified(checkpoint: Checkpoint): Promise<boolean>
  selectFirst(): Promise<void>
  result(): Promise<{ provider: 'MOCK'; profile: string }>
}
export class MockProvider implements Provider {
  constructor(
    private page: Page,
    private origin: string,
  ) {}
  private async wait(stage: string) {
    await this.page.locator('main[data-stage="' + stage + '"]').waitFor({ state: 'visible' })
  }
  async open() {
    await this.page.goto(this.origin + '/mock', { waitUntil: 'domcontentloaded' })
    await this.wait('email')
  }
  async fill(email: string) {
    await this.page.locator('#email').fill(email)
    await this.page.locator('#enter').click()
    await this.wait('continue')
  }
  async proceed() {
    await this.page.locator('#continue').click()
    await this.wait('verify-email')
  }
  async verified(checkpoint: Checkpoint) {
    if (this.page.isClosed() || this.page.url() !== this.origin + '/mock') return false
    return this.page
      .locator(
        checkpoint === 'EMAIL'
          ? 'main[data-stage="profiles"] #profile-1'
          : 'main[data-stage="success"][data-profile="1"] #welcome',
      )
      .isVisible()
  }
  async selectFirst() {
    await this.page.locator('#profile-1').click()
    await this.wait('verify-profile')
  }
  async result() {
    if (!(await this.verified('PROFILE'))) throw Error('PROFILE_UNVERIFIED')
    return { provider: 'MOCK' as const, profile: 'Luna' }
  }
}
