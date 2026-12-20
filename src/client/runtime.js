/**
 * React 来自 DSH 的浏览器模块表。
 *
 * esbuild 只把 `react` 保留成 require，不打包；client.js 的 factory
 * 收到的 require 会解析到宿主提供的 React。
 */
import React from 'react'

export { React }
export const h = React.createElement
export const useState = React.useState
export const useEffect = React.useEffect
export const useRef = React.useRef
export const useCallback = React.useCallback
export const useMemo = React.useMemo
