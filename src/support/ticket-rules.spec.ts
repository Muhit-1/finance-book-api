import { describe, expect, it } from 'vitest';
import { canUserReply, cleanText, pushText, statusAfterStaffReply, statusAfterUserReply } from './ticket-rules.js';

describe('cleanText', () => {
  it('removes control characters but keeps line breaks and tabs, and trims', () => {
    expect(cleanText('  hello\u0000 world\u0007\r\nnext\tline  ')).toBe('hello world\nnext\tline');
  });
  it('gives an empty string for nothing but blanks', () => expect(cleanText(' \u0000 \n ')).toBe(''));
});

describe('ticket status rules', () => {
  it('lets a person answer anything except a closed ticket', () => {
    expect(canUserReply('OPEN')).toBe(true);
    expect(canUserReply('RESOLVED')).toBe(true);
    expect(canUserReply('CLOSED')).toBe(false);
  });

  it('puts a ticket back in front of staff after the person answers', () => {
    expect(statusAfterUserReply('WAITING_USER', false)).toBe('OPEN');
    expect(statusAfterUserReply('WAITING_USER', true)).toBe('IN_PROGRESS');
    expect(statusAfterUserReply('RESOLVED', false)).toBe('OPEN');
    expect(statusAfterUserReply('CLOSED', true)).toBe('CLOSED');
  });

  it('waits for the person after a staff reply, unless staff chose another state', () => {
    expect(statusAfterStaffReply('OPEN')).toBe('WAITING_USER');
    expect(statusAfterStaffReply('IN_PROGRESS')).toBe('WAITING_USER');
    expect(statusAfterStaffReply('RESOLVED')).toBe('RESOLVED');
  });

  it('writes a push text that never carries the message', () => {
    expect(pushText('reply', 12)).toEqual({ title: 'New reply from support', body: 'Ticket T-0012 has a new reply.' });
  });
});
