// Copyright Epic Games, Inc. All Rights Reserved.
/*===========================================================================
	Generated code exported from UnrealHeaderTool.
	DO NOT modify this manually! Edit the corresponding .h files instead!
===========================================================================*/

#include "UObject/GeneratedCppIncludes.h"
#include "NmgMissionDefinition.h"

PRAGMA_DISABLE_DEPRECATION_WARNINGS
static_assert(!UE_WITH_CONSTINIT_UOBJECT, "This generated code can only be compiled with !UE_WITH_CONSTINIT_UOBJECT");
void EmptyLinkFunctionForGeneratedCodeNmgMissionDefinition() {}

// ********** Begin Cross Module References ********************************************************
ENGINE_API UClass* Z_Construct_UClass_UPrimaryDataAsset(ETypeConstructPhase);
// ********** End Cross Module References **********************************************************

// ********** Begin Same Module References *********************************************************
UPackage* Z_Construct_UPackage__Script_NmgGameDevRuntime(ETypeConstructPhase);
NMGGAMEDEVRUNTIME_API UClass* Z_Construct_UClass_UNmgMissionDefinition(ETypeConstructPhase);
NMGGAMEDEVRUNTIME_API UClass* Z_Construct_UClass_UNmgMissionDefinition(ETypeConstructPhase);
// ********** End Same Module References ***********************************************************
#define UHT_STRUCT_BASE(INIT) UE::CodeGen::ConstInit::TCompiledInObjectPtr<const FStructBaseChain>(UE::Private::AsStructBaseChain(INIT))

// ********** Begin Class UNmgMissionDefinition ****************************************************
#ifdef UHT_STATICS
#error UHT_STATICS already defined
#endif
#define UHT_STATICS Z_Construct_UClass_UNmgMissionDefinition_Statics
struct UHT_STATICS
{
#if WITH_METADATA
	static constexpr UECodeGen_Private::FMetaDataPairParam Type_MetaData[] = {
		{ "BlueprintType", "true" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/**\n * Data asset for one mission.  The design scaffold creates these from a docs/design mission entry\n * (#112 FR6).  The asset's primary asset type is NmgMission.\n */" },
#endif
		{ "IncludePath", "NmgMissionDefinition.h" },
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "Data asset for one mission.  The design scaffold creates these from a docs/design mission entry\n(#112 FR6).  The asset's primary asset type is NmgMission." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_MissionName_MetaData[] = {
		{ "Category", "Mission" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/** The mission's display name, from the design entry's name. */" },
#endif
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "The mission's display name, from the design entry's name." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_Act_MetaData[] = {
		{ "Category", "Mission" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/** The act the mission belongs to.  0 when the design entry names no act. */" },
#endif
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "The act the mission belongs to.  0 when the design entry names no act." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_Region_MetaData[] = {
		{ "Category", "Mission" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/** The asset name of the region the mission takes place in, or None. */" },
#endif
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "The asset name of the region the mission takes place in, or None." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_DependsOn_MetaData[] = {
		{ "Category", "Mission" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/** The asset names of the missions and other entries this mission depends on. */" },
#endif
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "The asset names of the missions and other entries this mission depends on." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_DesignDocPath_MetaData[] = {
		{ "Category", "Mission" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/** The design doc this asset was scaffolded from, relative to the project root. */" },
#endif
		{ "ModuleRelativePath", "Public/NmgMissionDefinition.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "The design doc this asset was scaffolded from, relative to the project root." },
#endif
	};
#endif // WITH_METADATA

// ********** Begin Class UNmgMissionDefinition constinit property declarations ********************
	static const UECodeGen_Private::FStrPropertyParams NewProp_MissionName;
	static const UECodeGen_Private::FIntPropertyParams NewProp_Act;
	static const UECodeGen_Private::FNamePropertyParams NewProp_Region;
	static const UECodeGen_Private::FNamePropertyParams NewProp_DependsOn_Inner;
	static const UECodeGen_Private::FArrayPropertyParams NewProp_DependsOn;
	static const UECodeGen_Private::FStrPropertyParams NewProp_DesignDocPath;
	static const UECodeGen_Private::FPropertyParamsBase* const PropPointers[];
// ********** End Class UNmgMissionDefinition constinit property declarations **********************
	static FTypeConstructFunc* DependentSingletons[];
	static constexpr FCppClassTypeInfoStatic StaticCppClassTypeInfo = {
		TCppClassTypeTraits<UNmgMissionDefinition>::IsAbstract,
	};
	static const UECodeGen_Private::FClassParams ClassParams;
}; // struct UHT_STATICS

// ********** Begin Class UNmgMissionDefinition Property Definitions *******************************
const UECodeGen_Private::FStrPropertyParams UHT_STATICS::NewProp_MissionName = { "MissionName", nullptr, (EPropertyFlags)0x0010000000000015, UECodeGen_Private::EPropertyGenFlags::Str, nullptr, nullptr, 1, STRUCT_OFFSET(UNmgMissionDefinition, MissionName), METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_MissionName_MetaData), NewProp_MissionName_MetaData) };
const UECodeGen_Private::FIntPropertyParams UHT_STATICS::NewProp_Act = { "Act", nullptr, (EPropertyFlags)0x0010000000000015, UECodeGen_Private::EPropertyGenFlags::Int, nullptr, nullptr, 1, STRUCT_OFFSET(UNmgMissionDefinition, Act), METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_Act_MetaData), NewProp_Act_MetaData) };
const UECodeGen_Private::FNamePropertyParams UHT_STATICS::NewProp_Region = { "Region", nullptr, (EPropertyFlags)0x0010000000000015, UECodeGen_Private::EPropertyGenFlags::Name, nullptr, nullptr, 1, STRUCT_OFFSET(UNmgMissionDefinition, Region), METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_Region_MetaData), NewProp_Region_MetaData) };
const UECodeGen_Private::FNamePropertyParams UHT_STATICS::NewProp_DependsOn_Inner = { "DependsOn", nullptr, (EPropertyFlags)0x0000000000000000, UECodeGen_Private::EPropertyGenFlags::Name, nullptr, nullptr, 1, 0, METADATA_PARAMS(0, nullptr) };
const UECodeGen_Private::FArrayPropertyParams UHT_STATICS::NewProp_DependsOn = { "DependsOn", nullptr, (EPropertyFlags)0x0010000000000015, UECodeGen_Private::EPropertyGenFlags::Array, nullptr, nullptr, 1, STRUCT_OFFSET(UNmgMissionDefinition, DependsOn), EArrayPropertyFlags::None, METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_DependsOn_MetaData), NewProp_DependsOn_MetaData) };
const UECodeGen_Private::FStrPropertyParams UHT_STATICS::NewProp_DesignDocPath = { "DesignDocPath", nullptr, (EPropertyFlags)0x0010000000000015, UECodeGen_Private::EPropertyGenFlags::Str, nullptr, nullptr, 1, STRUCT_OFFSET(UNmgMissionDefinition, DesignDocPath), METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_DesignDocPath_MetaData), NewProp_DesignDocPath_MetaData) };
const UECodeGen_Private::FPropertyParamsBase* const UHT_STATICS::PropPointers[] = {
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_MissionName,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_Act,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_Region,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_DependsOn_Inner,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_DependsOn,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_DesignDocPath,
};
static_assert(UE_ARRAY_COUNT(UHT_STATICS::PropPointers) < 2048);
// ********** End Class UNmgMissionDefinition Property Definitions *********************************
FTypeConstructFunc* UHT_STATICS::DependentSingletons[] = {
	(FTypeConstructFunc*)Z_Construct_UClass_UPrimaryDataAsset,
	(FTypeConstructFunc*)Z_Construct_UPackage__Script_NmgGameDevRuntime,
};
static_assert(UE_ARRAY_COUNT(UHT_STATICS::DependentSingletons) < 16);
const UECodeGen_Private::FClassParams UHT_STATICS::ClassParams = {
	&Z_Construct_UClass_UNmgMissionDefinition,
	nullptr,
	&StaticCppClassTypeInfo,
	DependentSingletons,
	nullptr,
	UHT_STATICS::PropPointers,
	nullptr,
	UE_ARRAY_COUNT(DependentSingletons),
	0,
	UE_ARRAY_COUNT(UHT_STATICS::PropPointers),
	0,
	0x001000A0u,
	METADATA_PARAMS(UE_ARRAY_COUNT(UHT_STATICS::Type_MetaData), UHT_STATICS::Type_MetaData)
};
FClassRegistrationInfo Z_Registration_Info_UClass_UNmgMissionDefinition;
UClass* Z_Construct_UClass_UNmgMissionDefinition(ETypeConstructPhase Phase)
{
	if (Phase == ETypeConstructPhase::Inner)
	{
		using TClass = UNmgMissionDefinition;
		if (!Z_Registration_Info_UClass_UNmgMissionDefinition.InnerSingleton)
		{
			GetPrivateStaticClassBody(
				TClass::StaticPackage(),
				TEXT("NmgMissionDefinition"),
				Z_Registration_Info_UClass_UNmgMissionDefinition.InnerSingleton,
				nullptr,
				DataSizeOf<TClass>(),
				alignof(TClass),
				TClass::StaticClassFlags,
				TClass::StaticClassCastFlags(),
				TClass::StaticConfigName(),
				(UClass::ClassConstructorType)InternalConstructor<TClass>,
				(UClass::ClassVTableHelperCtorCallerType)InternalVTableHelperCtorCaller<TClass>,
				UOBJECT_CPPCLASS_STATICFUNCTIONS_FORCLASS(TClass),
				&TClass::Super::StaticClass,
				&TClass::WithinClass::StaticClass
			);
		}
		return Z_Registration_Info_UClass_UNmgMissionDefinition.InnerSingleton;
	}
	if (!Z_Registration_Info_UClass_UNmgMissionDefinition.OuterSingleton)
	{
		UECodeGen_Private::ConstructUClass(Z_Registration_Info_UClass_UNmgMissionDefinition.OuterSingleton, UHT_STATICS::ClassParams);
	}
	return Z_Registration_Info_UClass_UNmgMissionDefinition.OuterSingleton;
}
#undef UHT_STATICS
UNmgMissionDefinition::UNmgMissionDefinition(const FObjectInitializer& ObjectInitializer) : Super(ObjectInitializer) {}
DEFINE_VTABLE_PTR_HELPER_CTOR_NS(, UNmgMissionDefinition);
UNmgMissionDefinition::~UNmgMissionDefinition() {}
// ********** End Class UNmgMissionDefinition ******************************************************

// ********** Begin Registration *******************************************************************
#ifdef UHT_STATICS
#error UHT_STATICS already defined
#endif
#define UHT_STATICS Z_CompiledInDeferFile_FID_Volumes_Fast_Brick_source_repos_nmg_game_dev_plugins_nmg_game_dev_ue_plugin_Source_NmgGameDevRuntime_Public_NmgMissionDefinition_h__Script_NmgGameDevRuntime_Statics
struct UHT_STATICS
{
	static constexpr FClassRegisterCompiledInInfo ClassInfo[] = {
		{ Z_Construct_UClass_UNmgMissionDefinition, TEXT("UNmgMissionDefinition"), &Z_Registration_Info_UClass_UNmgMissionDefinition, CONSTRUCT_RELOAD_VERSION_INFO(FClassReloadVersionInfo, sizeof(UNmgMissionDefinition), 2414007582U) },
	};
}; // UHT_STATICS 
static FRegisterCompiledInInfo Z_CompiledInDeferFile_FID_Volumes_Fast_Brick_source_repos_nmg_game_dev_plugins_nmg_game_dev_ue_plugin_Source_NmgGameDevRuntime_Public_NmgMissionDefinition_h__Script_NmgGameDevRuntime_97906b77da36e1ea30484b902d7ae87378351388{
	TEXT("/Script/NmgGameDevRuntime"),
	UHT_STATICS::ClassInfo, UE_ARRAY_COUNT(UHT_STATICS::ClassInfo),
	nullptr, 0,
	nullptr, 0,
	nullptr, 0,
};
#undef UHT_STATICS
// ********** End Registration *********************************************************************
#undef UHT_STRUCT_BASE

PRAGMA_ENABLE_DEPRECATION_WARNINGS
