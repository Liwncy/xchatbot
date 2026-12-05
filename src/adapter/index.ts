import {douyinAdapter} from './douyin/channel.js';
import {golemAdapter} from './golem/channel.js';
import {webAdapter} from './web/channel.js';
import type {ChannelAdapter} from './types.js';

const adapters: Record<string, ChannelAdapter> = {
    [golemAdapter.platform]: golemAdapter,
    [webAdapter.platform]: webAdapter,
    [douyinAdapter.platform]: douyinAdapter,
};

export function getAdapter(platform: string): ChannelAdapter | undefined {
    return adapters[platform];
}

export type {
    ChannelAdapter,
    DirectoryPerson,
    HongbaoClaimResult,
    HongbaoScene,
    RevokeReason,
    RevokeResult,
    RoomMember,
    SendReceipt,
} from './types.js';
