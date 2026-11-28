import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it,vi} from 'vitest';
import {readInterval,readPaceLabel,TagReadSettingsEditor} from './tag-read-settings';

describe('读取设置',()=>{
 it('validates the integer limits without silently rounding or assuming an empty value',()=>{
  for(const value of ['',' ','0','2','12.3','4e2','3601'])expect(readInterval(value)).toBeNull();
  for(const seconds of [3,60,3600])expect(readInterval(String(seconds))).toBe(seconds);
 });
 it('displays the saved interval and requires an explicit save',()=>{
  const settings={mode:'interval',intervalSeconds:60} as const,onSave=vi.fn();
  const html=renderToStaticMarkup(<TagReadSettingsEditor settings={settings} busy={false} onCancel={()=>{}} onSave={onSave}/>);
  expect(html).toContain('min="3"');
  expect(html).toContain('max="3600"');
  expect(html).toContain('value="60"');
  expect(html).toContain('保存读取设置');
  expect(onSave).not.toHaveBeenCalled();
  expect(readPaceLabel(settings)).toContain('60 秒');
 });
 it('shows manual progression without promising an automatic timer',()=>{
  const settings={mode:'manual',intervalSeconds:60} as const;
  const html=renderToStaticMarkup(<TagReadSettingsEditor settings={settings} busy={false} onCancel={()=>{}} onSave={()=>{}}/>);
  expect(html).not.toContain('type="number"');
  expect(html).toContain('每次点击只打开一篇');
  expect(readPaceLabel(settings)).not.toContain('秒');
 });
});
