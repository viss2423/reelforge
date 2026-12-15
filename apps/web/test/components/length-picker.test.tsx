/** 5, 10 and 15 seconds in one tap, longer ones behind Custom, or any length typed in. */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { LengthPicker, parseSeconds } from '@/components/LengthPicker.tsx'

const setup = (start = 15) => {
  const seen = vi.fn<(seconds: number) => void>()
  const Host = () => {
    const [v, setV] = useState(start)
    return (
      <LengthPicker
        value={v}
        onChange={(n) => {
          seen(n)
          setV(n)
        }}
      />
    )
  }
  render(<Host />)
  return seen
}

describe('LengthPicker', () => {
  it('reads the ways people write a length', () => {
    expect(['7', '7.5', '7,5 s', '1:30', '12 seconds'].map(parseSeconds)).toEqual([
      7, 7.5, 7.5, 90, 12,
    ])
    expect(['', 'abc', '0', '-4', '999', '1:99'].map(parseSeconds)).toEqual(
      Array.from({ length: 6 }, () => undefined),
    )
  })

  it('offers 5, 10 and 15, and keeps longer ones apart', () => {
    const seen = setup()
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual([
      '5 s',
      '10 s',
      '15 s',
      'Custom',
    ])
    expect(screen.queryByRole('button', { name: '60 s' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '5 s' }))
    expect(seen).toHaveBeenLastCalledWith(5)
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    fireEvent.click(screen.getByRole('button', { name: '60 s' }))
    expect(seen).toHaveBeenLastCalledWith(60)
  })

  it('takes a typed length and says when it is not one', () => {
    const seen = setup(7)
    const box = screen.getByTestId('length-custom')
    fireEvent.change(box, { target: { value: '8.5' } })
    expect(seen).toHaveBeenLastCalledWith(8.5)
    fireEvent.change(box, { target: { value: '500' } })
    expect(seen).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toMatch(/1 to 180/)
  })
})
