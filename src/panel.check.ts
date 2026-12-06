import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  populated: {
    storage: {
      exportIndex: {
        'antigravity:demo-1': {
          signature: '1:1',
          notePath: 'C:\\Vault\\AI Chats\\orca\\demo.md',
          exportedAt: 1796500000000,
          contentHash: 'abc'
        }
      }
    }
  }
})
