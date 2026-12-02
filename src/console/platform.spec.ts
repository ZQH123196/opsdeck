/**
 * 锁死路径翻译口径：Windows 路径原样返回，else 才问 wslpath。
 */

import { describe, expect, it } from 'vitest'

import { toWindowsPath, toWslPath } from './platform.js'

describe('toWindowsPath', () => {
  it('已是盘符路径时原样返回，不执行外部命令', () => {
    expect(toWindowsPath('C:\\Users\\zqh\\profile')).toBe('C:\\Users\\zqh\\profile')
  })

  it('UNC 路径原样返回', () => {
    expect(toWindowsPath('\\\\wsl.localhost\\Ubuntu\\home')).toBe('\\\\wsl.localhost\\Ubuntu\\home')
  })
})

describe('toWslPath', () => {
  it('盘符路径换成 /mnt', () => {
    expect(toWslPath('C:\\Users\\zqh\\AppData')).toBe('/mnt/c/Users/zqh/AppData')
  })

  it('已经是 WSL 路径时原样返回', () => {
    expect(toWslPath('/home/zqh')).toBe('/home/zqh')
  })
})
