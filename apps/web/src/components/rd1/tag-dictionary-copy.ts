import type {PGY_DICTIONARY_VERSION} from '../../../../server/src/domain/pgy-tag-dictionary';

const dictionaryVersion:typeof PGY_DICTIONARY_VERSION='pgy-2026-11';
const dictionaryName='蒲公英标签字典（2026-11）';

export const tagDictionaryGuidance=`新标签从${dictionaryName}的博主类目、擅长内容和博主人设中选取。博主人设须有本人自述或直接说明其身份的证据。`;

export function savedTagDictionaryName(version?:string|null){
 return version===dictionaryVersion?dictionaryName:undefined;
}
